// paths.js: how the page names files relative to the project folder.
//
// The session's relative paths resolve against the project folder (see
// `cw_app/cw_app.md`), so a bank chosen inside the folder is stored
// relative and the folder stays movable; one chosen elsewhere stays absolute,
// because the page cannot know a relative route that survives a move.

/** Plain-text word list and dictionary extensions offered by importers and editors. */
export const WORD_LIST_EXTENSIONS = Object.freeze([
  "txt",
  "lst",
  "dict",
  "words",
  "csv",
]);

/** Setting file chooser extensions: JSON banks plus all plain-text list types. */
export const LIST_EXTENSIONS = Object.freeze(["json", ...WORD_LIST_EXTENSIONS]);

/**
 * `path` relative to `folder` when it lies inside it, else `path` unchanged.
 * @param {string} folder an absolute folder, with or without a trailing slash
 * @param {string} path an absolute file path
 */
export function projectRelative(folder, path) {
  const prefix = folder.endsWith("/") ? folder : `${folder}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/**
 * Whether `path` (relative to `folder`, or absolute) names a file inside
 * `folder`. The backend still enforces containment after resolving symlinks.
 * @param {string} folder
 * @param {string} path
 */
export function isInsideProject(folder, path) {
  const rel = projectRelative(folder, path);
  if (rel.startsWith("/")) {
    return false;
  }
  let depth = 0;
  for (const part of rel.split("/")) {
    if (part === "" || part === ".") {
      continue;
    }
    depth += part === ".." ? -1 : 1;
    if (depth < 0) {
      return false;
    }
  }
  return depth > 0;
}

/**
 * Normalize a slash-separated path by collapsing `.`, `..`, and duplicate `/`.
 * @param {string} path
 */
export function normalizeRelPath(path) {
  const isAbs = path.startsWith("/");
  /** @type {string[]} */
  const parts = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") {
      continue;
    }
    if (part === "..") {
      if (parts.length > 0 && parts.at(-1) !== "..") {
        parts.pop();
      } else if (!isAbs) {
        parts.push("..");
      }
    } else {
      parts.push(part);
    }
  }
  return (isAbs ? "/" : "") + parts.join("/");
}

/**
 * Canonicalize `path` relative to `folder` when inside it, collapsing `.`, `..`, and `//`.
 * @param {string | null} folder
 * @param {string} path
 */
export function canonicalBankPath(folder, path) {
  const normalized = normalizeRelPath(path);
  if (folder === null) {
    return normalized;
  }
  return normalizeRelPath(
    projectRelative(normalizeRelPath(folder), normalized),
  );
}

/**
 * The last name in `folder`, for the toolbar's project label.
 * @param {string} folder
 */
export function folderName(folder) {
  const parts = folder.split("/").filter(Boolean);
  return parts.at(-1) ?? folder;
}
