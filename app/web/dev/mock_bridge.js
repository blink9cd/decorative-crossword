// mock_bridge.js: a stand-in for the app's Swift shell, for browser checks only.
//
// Never shipped: the app copies `web/` minus `dev/`. `dev/stage.mjs` writes a
// staged copy of the page that loads this as a classic script ahead of the
// page's module, so `window.webkit.messageHandlers.pageApp` exists when the
// page looks for it, exactly as it does in the app's window.
//
// It answers the way the shell does: asynchronously, through
// `window.pageApp.receive(<json text>)`, with `{id, ok, reply}` or
// `{id, ok: false, error}`. Run actions answer from app/samples/replies;
// project actions are synthesized over an in-memory set of project folders,
// in the shapes the backend's project actions answer. A second backend action
// while one is in flight is answered `busy`, as the shell answers it.
//
// Tests drive it through `window.mockBridge`: `calls` lists every message
// posted, `queue(action, reply)` sets the next reply for an action (for a
// backend action, `{fixture: "<reply file>"}`, `{reply: <envelope>}`, or
// `{error: {kind, detail}}`), `emit(message)` sends an event such as a menu
// item, `hold(action)` keeps the next backend reply for an action back until
// `release(action)` (a long fill, say), `answered` lists the ids of replies in
// delivery order, and `timeline` lists every post and reply in the order they
// happened. A run held with `hold(action, {stoppable: true})` ends as the
// shell ends one on Stop: the `cancel` native action answers it `canceled` at
// once. A `fill` answers with the project's next round number. Opening the staged
// page with `?mock-open=sample` (or the staged `sample.html`, whose script
// tag carries `data-open="sample"`) opens the sample project at load.
(() => {
  // Read while this script runs: currentScript is null once it has finished.
  const openAtLoad =
    new URLSearchParams(location.search).get("mock-open") ??
    document.currentScript?.dataset.open;
  const FIXTURES = "dev/fixtures/";
  const SAMPLE_FOLDER = "/mock/Sample";
  const NATIVE = new Set([
    "choose-folder",
    "choose-file",
    "save-file",
    "reveal",
    "open-recent",
    "cancel",
  ]);
  const RUN_FIXTURES = {
    fill: "fill-exit0.json",
    gaps: "gaps.json",
    shade: "shade-word.json",
    preview: "fill-exit0.json",
  };
  const BANK_FILES = {
    "/mock/banks/tricky.json": "dev/banks/tricky.json",
    "../../samples/heart_mask/bank.json": "dev/banks/heart.json",
  };
  const NATIVE_DEFAULTS = {
    "choose-folder": { path: SAMPLE_FOLDER },
    "choose-file": { path: "/mock/banks/tricky.json" },
    "save-file": { path: null },
  };

  /** @type {Array<{action: string, request: any}>} */
  const calls = [];
  /** @type {Record<string, any[]>} */
  const queued = {};
  /** @type {Map<string, {session: any, rounds: number[]}>} */
  const projects = new Map();
  /** @type {Map<string, string>} */
  const bankTexts = new Map();
  /** @type {Map<string, {nextIndex: number, bank: string, text: string}>} */
  const stagedSaves = new Map();
  /** @type {Map<string, string>} */
  const wordLists = new Map();
  let backendInFlight = 0;
  /** @type {Record<string, {promise: Promise<void>, release: () => void, stoppable: boolean}>} */
  const held = {};
  /** @type {string[]} */
  const answered = [];
  /** @type {Array<{kind: string, id: string, action?: string}>} */
  const timeline = [];
  /** The held, stoppable run in flight, if any: `{action, canceled}`. */
  let stoppable = null;

  const fetchJson = async (path) => (await fetch(path)).json();

  function send(message) {
    setTimeout(() => {
      if (message.id !== undefined) {
        answered.push(message.id);
        timeline.push({ kind: "reply", id: message.id });
      }
      window.pageApp.receive(JSON.stringify(message));
    }, 5);
  }

  function envelope(action, result, exit = 0, report = "") {
    return { schema: 1, action, exit, report, warnings: [], result };
  }

  function maskErrors(mask) {
    if (mask.length === 0) {
      return [{ line: null, reason: "the mask has no rows" }];
    }
    const width = mask[0].length;
    const ragged = mask.findIndex((row) => row.length !== width);
    if (ragged >= 0) {
      return [
        { line: ragged + 1, reason: "the row is not as wide as the first" },
      ];
    }
    if (mask.every((row) => !row.includes("."))) {
      return [{ line: null, reason: "every cell is forbidden" }];
    }
    return [];
  }

  async function sampleProject() {
    if (!projects.has(SAMPLE_FOLDER)) {
      const session = await fetchJson(`${FIXTURES}session.json`);
      projects.set(SAMPLE_FOLDER, { session, rounds: [1, 2] });
    }
    return projects.get(SAMPLE_FOLDER);
  }

  async function freshSession() {
    const sample = await fetchJson(`${FIXTURES}session.json`);
    return { ...sample, banks: [], mask: [], pins: [], current_round: 0 };
  }

  async function bankAnswers(folder, paths, offset = 0, limit = 200) {
    const answers = [];
    const themes = {};
    const errors = [];
    for (const path of paths) {
      const saved = bankTexts.get(`${folder}\0${path}`);
      let bank;
      if (saved !== undefined) {
        try {
          bank = JSON.parse(saved);
        } catch (error) {
          errors.push(`${path}: ${error.message}`);
          continue;
        }
      } else if (path in BANK_FILES) {
        bank = await fetchJson(BANK_FILES[path]);
      } else {
        errors.push(`${path}: no such bank`);
        continue;
      }
      if (!bank || typeof bank !== "object" || !Array.isArray(bank.entries)) {
        errors.push(`${path}: bank must hold an entries list`);
        continue;
      }
      for (const [key, info] of Object.entries(bank.themes ?? {})) {
        themes[key] ??= { label: info.label, summary: info.summary };
      }
      for (const entry of bank.entries) {
        if (!answers.some((known) => known.answer === entry.answer)) {
          const written = entry.spelling ?? entry.answer;
          answers.push({
            answer: entry.answer,
            theme: entry.theme ?? null,
            written,
          });
        }
      }
    }
    const errResult = {
      answers: [],
      themes: {},
      bank_errors: errors,
      offset: 0,
      total_answers: 0,
      next_offset: 0,
      has_more: false,
    };
    if (errors.length > 0) {
      return envelope("bank-answers", errResult, 2, `${errors.join("\n")}\n`);
    }
    const page = answers.slice(offset, offset + limit);
    const nextOffset = offset + page.length;
    return envelope("bank-answers", {
      answers: page,
      themes,
      bank_errors: [],
      offset,
      total_answers: answers.length,
      next_offset: nextOffset,
      has_more: nextOffset < answers.length,
    });
  }

  async function newProject(folder) {
    if (projects.has(folder)) {
      const report = `${folder} is not empty: a new project needs a folder of its own\n`;
      return envelope("new-project", {}, 2, report);
    }
    const session = await freshSession();
    projects.set(folder, { session, rounds: [] });
    return envelope("new-project", { session });
  }

  async function openProject(folder) {
    const project =
      folder === SAMPLE_FOLDER ? await sampleProject() : projects.get(folder);
    if (project === undefined) {
      return envelope(
        "open-project",
        {},
        2,
        `${folder} is not a project folder\n`,
      );
    }
    return envelope("open-project", {
      session: project.session,
      rounds: project.rounds,
      adopted: false,
    });
  }

  const BACKEND = {
    "new-project": (request) => newProject(request.folder),
    "open-project": (request) => openProject(request.folder),
    "save-session": async (request) => {
      const project = projects.get(request.folder) ?? { rounds: [] };
      projects.set(request.folder, { ...project, session: request.session });
      return envelope("save-session", {
        mask_errors: maskErrors(request.session.mask),
      });
    },
    "check-mask": async (request) => {
      const errors = maskErrors(request.mask);
      return envelope(
        "check-mask",
        { mask_errors: errors },
        errors.length ? 2 : 0,
      );
    },
    "bank-answers": (request) =>
      bankAnswers(request.folder, request.banks, request.offset, request.limit),
    "read-bank": async (request) => {
      const text = bankTexts.get(`${request.folder}\0${request.bank}`);
      if (text === undefined) {
        return envelope("read-bank", {}, 2, `could not read ${request.bank}\n`);
      }
      return envelope("read-bank", {
        text,
        next_offset: text.length,
        total_chars: text.length,
        done: true,
      });
    },
    "save-bank": async (request) => {
      let fullText = request.text;
      if (request.chunk_id !== undefined) {
        const stageKey = `${request.folder}\0${request.chunk_id}`;
        const prior = stagedSaves.get(stageKey);
        if (request.chunk_index === 0) {
          stagedSaves.set(stageKey, {
            nextIndex: 1,
            bank: request.bank,
            text: request.text,
          });
        } else if (
          prior === undefined ||
          prior.bank !== request.bank ||
          prior.nextIndex !== request.chunk_index
        ) {
          stagedSaves.delete(stageKey);
          const msg = `unexpected chunk ${request.chunk_index} for ${request.bank}\n`;
          return envelope("save-bank", {}, 2, msg);
        } else {
          stagedSaves.set(stageKey, {
            nextIndex: prior.nextIndex + 1,
            bank: prior.bank,
            text: prior.text + request.text,
          });
        }
        fullText = stagedSaves.get(stageKey).text;
        if (request.done === false) {
          const msg = `staged chunk ${request.chunk_index} for ${request.bank}\n`;
          return envelope(
            "save-bank",
            { staged_bytes: fullText.length },
            0,
            msg,
          );
        }
        stagedSaves.delete(stageKey);
      }
      try {
        JSON.parse(fullText);
      } catch (error) {
        const msg = `bank file ${request.bank} is not valid JSON: ${error.message}\n`;
        return envelope("save-bank", {}, 2, msg);
      }
      bankTexts.set(`${request.folder}\0${request.bank}`, fullText);
      return envelope("save-bank", {}, 0, `saved ${request.bank}\n`);
    },
    "import-words": async (request) => {
      const bankName = String(request.bank).replace(/^\.\//, "");
      const key = `${request.folder}\0${bankName}`;
      const existing = request.create ? null : bankTexts.get(key);
      const bank = existing
        ? JSON.parse(existing)
        : { themes: {}, entries: [] };
      const gridForm = (word) => word.replace(/[\s'-]+/g, "");
      const spelling =
        /^'?[A-Z]+(?:'[A-Z]+)*'?(?:[ -]'?[A-Z]+(?:'[A-Z]+)*'?)*$/;
      const seen = new Set(bank.entries.map((e) => gridForm(e.answer)));
      const rawText =
        request.source_path !== undefined
          ? (wordLists.get(request.source_path) ?? "")
          : (request.words_text ?? "");
      const lines = rawText.split(/\r?\n/);
      let imported = 0;
      let duplicates = 0;
      let invalid = 0;
      const invalidSamples = [];
      lines.forEach((raw, idx) => {
        const s = raw.trim();
        if (!s || s.startsWith("#")) return;
        const word = s.replace(/\s+/g, " ").toUpperCase();
        const grid = gridForm(word);
        if (!spelling.test(word) || grid.length < 2) {
          invalid += 1;
          invalidSamples.push({
            line: idx + 1,
            text: s,
            reason: "invalid word",
          });
          return;
        }
        if (seen.has(grid)) {
          duplicates += 1;
          return;
        }
        seen.add(grid);
        bank.entries.push({ answer: word });
        imported += 1;
      });
      const summary = {
        bank: bankName,
        created: Boolean(request.create),
        imported,
        duplicates,
        invalid,
        invalid_samples: invalidSamples,
        total_entries: bank.entries.length,
      };
      if (request.create && imported === 0) {
        const msg = `no valid words to import into ${bankName}\n`;
        return envelope("import-words", summary, 2, msg);
      }
      bankTexts.set(key, JSON.stringify(bank, null, 2) + "\n");
      return envelope("import-words", summary);
    },
    "command-line": async () =>
      envelope("command-line", {
        argv: ["fill"],
        text: "decorative_crossword fill",
      }),
  };

  /** The envelope a run answers with, from its fixture; a fill makes a round. */
  async function runReply(action, request, file) {
    const reply = (await fetchJson(`${FIXTURES}replies/${file}`)).reply;
    if (action === "preview") {
      // A preview redraws a round: the fill fixture's picture, nothing more.
      return envelope("preview", { svg: reply.result.svg });
    }
    if (action === "fill" && reply.exit !== 2) {
      const project = projects.get(request.folder);
      const round = Math.max(0, ...(project?.rounds ?? [])) + 1;
      project?.rounds.push(round);
      reply.result = { ...reply.result, round };
    }
    return reply;
  }

  /** The queued answer for a backend action, as `{reply}` or `{error}`, or null. */
  async function queuedBackend(action, request) {
    const next = (queued[action] ?? []).shift();
    if (next === undefined) {
      return null;
    }
    if (next.fixture !== undefined) {
      return { reply: await runReply(action, request, next.fixture) };
    }
    return next;
  }

  async function answerBackend(message) {
    const { id, action, request } = message;
    if (backendInFlight > 0) {
      send({
        id,
        ok: false,
        error: { kind: "busy", detail: "an action is running" },
      });
      return;
    }
    backendInFlight += 1;
    try {
      const hold = held[action];
      if (hold !== undefined) {
        stoppable = hold.stoppable ? { action, canceled: false } : null;
        await hold.promise;
        const stopped = stoppable?.canceled === true;
        stoppable = null;
        if (stopped) {
          send({
            id,
            ok: false,
            error: { kind: "canceled", detail: "stopped" },
          });
          return;
        }
      }
      const override = await queuedBackend(action, request);
      let reply;
      if (override !== null) {
        if (override.error) {
          send({ id, ok: false, error: override.error });
          return;
        }
        reply = override.reply;
      } else if (action in RUN_FIXTURES) {
        reply = await runReply(action, request, RUN_FIXTURES[action]);
      } else if (action in BACKEND) {
        reply = await BACKEND[action](request);
      } else {
        send({
          id,
          ok: false,
          error: { kind: "unknown-action", detail: action },
        });
        return;
      }
      send({ id, ok: true, reply });
    } finally {
      backendInFlight -= 1;
    }
  }

  function answerNative(message) {
    const { id, action } = message;
    if (action === "cancel" && stoppable !== null) {
      // As the shell: the kill ends the run, which then answers `canceled`.
      stoppable.canceled = true;
      held[stoppable.action]?.release();
      delete held[stoppable.action];
    }
    const reply =
      (queued[action] ?? []).shift() ?? NATIVE_DEFAULTS[action] ?? {};
    if (reply.error) {
      send({ id, ok: false, error: reply.error });
      return;
    }
    send({ id, ok: true, reply });
  }

  function postMessage(message) {
    calls.push(JSON.parse(JSON.stringify(message)));
    timeline.push({ kind: "post", id: message.id, action: message.action });
    if (NATIVE.has(message.action)) {
      answerNative(message);
    } else {
      answerBackend(message);
    }
  }

  window.webkit = { messageHandlers: { pageApp: { postMessage } } };
  window.mockBridge = {
    calls,
    queue(action, reply) {
      (queued[action] ??= []).push(reply);
    },
    emit: send,
    answered,
    timeline,
    hold(action, { stoppable: canStop = false } = {}) {
      let release;
      const promise = new Promise((resolve) => (release = resolve));
      held[action] = { promise, release, stoppable: canStop };
    },
    release(action) {
      held[action]?.release();
      delete held[action];
    },
    setBank(folder, bank, text) {
      bankTexts.set(`${folder}\0${bank}`, text);
    },
    setWordList(path, text) {
      wordLists.set(path, text);
    },
  };

  if (openAtLoad === "sample") {
    window.addEventListener("load", () =>
      send({ event: "menu", item: "open" }),
    );
  }
})();
