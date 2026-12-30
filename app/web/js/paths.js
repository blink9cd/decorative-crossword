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

const WINDOWS_BACKSLASH_RE = /^(?:[A-Za-z]:[\\/]|\\\\)/;
/** Matches Windows drive (`C:\`, `C:/`) and UNC (`\\`, `//`) path prefixes. */
export const WINDOWS_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/;
const WINDOWS_DRIVE_SLASH_RE = /^[A-Za-z]:\//;
const WINDOWS_DRIVE_REL_RE = /^[A-Za-z]:(?![\\/])/;

/**
 * Convert Windows backslashes to `/` when `windows` is true or `path` begins
 * with a Windows drive (`C:\`, `C:/`) or UNC (`\\`) prefix, leaving POSIX
 * filenames with `\` intact.
 * @param {string} path
 * @param {boolean} [windows]
 */
function toPosixIfWindows(path, windows = false) {
  return windows || WINDOWS_BACKSLASH_RE.test(path)
    ? path.replaceAll("\\", "/")
    : path;
}

/**
 * Whether a slash-normalized `path` is absolute (POSIX `/`, UNC `//`, or drive `C:/`).
 * @param {string} path
 */
function isAbsolutePath(path) {
  return path.startsWith("/") || WINDOWS_DRIVE_SLASH_RE.test(path);
}

/**
 * Normalize separators and collapse duplicate `/` on absolute paths (preserving
 * UNC `//` when the path began with `\\` or `preserveUnc` is true).
 * @param {string} path
 * @param {boolean} preserveUnc
 * @param {boolean} windows
 */
function collapseSlashes(path, preserveUnc, windows) {
  const isUncBackslash = path.startsWith("\\\\");
  const slash = toPosixIfWindows(path, windows);
  if ((isUncBackslash || preserveUnc) && slash.startsWith("//")) {
    return "//" + slash.slice(2).replace(/\/+/g, "/");
  }
  if (isAbsolutePath(slash)) {
    return slash.replace(/\/+/g, "/");
  }
  return slash;
}

/**
 * `path` relative to `folder` when it lies inside it, else `path` unchanged.
 * @param {string} folder an absolute folder, with or without a trailing slash
 * @param {string} path an absolute file path
 */
export function projectRelative(folder, path) {
  const cleanFolder = toPosixIfWindows(folder);
  const cleanPath = toPosixIfWindows(path);
  const prefix = cleanFolder.endsWith("/") ? cleanFolder : `${cleanFolder}/`;
  const matches = WINDOWS_PATH_RE.test(folder)
    ? cleanPath.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase()
    : cleanPath.startsWith(prefix);
  return matches ? cleanPath.slice(prefix.length) : path;
}

/**
 * Whether `path` (relative to `folder`, or absolute) names a file inside
 * `folder`. The backend still enforces containment after resolving symlinks.
 * @param {string} folder
 * @param {string} path
 */
export function isInsideProject(folder, path) {
  const isWin = WINDOWS_PATH_RE.test(folder);
  if (isWin && WINDOWS_DRIVE_REL_RE.test(path)) {
    return false;
  }
  const uncFolder = folder.startsWith("\\\\") || folder.startsWith("//");
  const cleanFolder = collapseSlashes(folder, uncFolder, isWin);
  const cleanPath = collapseSlashes(path, uncFolder, isWin);
  const rel = projectRelative(cleanFolder, cleanPath);
  if (isAbsolutePath(rel)) {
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
 * Normalize a path by collapsing `.`, `..`, and duplicate separators.
 * @param {string} path
 * @param {boolean} [windows]
 */
export function normalizeRelPath(path, windows = false) {
  const slash = toPosixIfWindows(path, windows);
  let root = "";
  let rest = slash;
  if (WINDOWS_DRIVE_SLASH_RE.test(slash)) {
    root = slash.slice(0, 3);
    rest = slash.slice(3);
  } else if (slash.startsWith("//")) {
    root = "//";
    rest = slash.slice(2);
  } else if (slash.startsWith("/")) {
    root = "/";
    rest = slash.slice(1);
  }
  const isAbs = root !== "";
  /** @type {string[]} */
  const parts = [];
  for (const part of rest.split("/")) {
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
  return root + parts.join("/");
}

/**
 * Deduplication key for `path`: case-folded on Windows, exact on POSIX.
 * @param {string} path
 * @param {boolean} [windows]
 */
export function pathKey(path, windows = false) {
  return windows ? path.toLowerCase() : path;
}

/**
 * Canonicalize `path` relative to `folder` when inside it, collapsing `.`, `..`, and `//`.
 * @param {string | null} folder
 * @param {string} path
 */
export function canonicalBankPath(folder, path) {
  if (folder === null) {
    return normalizeRelPath(path);
  }
  const isWin = WINDOWS_PATH_RE.test(folder);
  const normalized = normalizeRelPath(path, isWin);
  return normalizeRelPath(
    projectRelative(normalizeRelPath(folder, isWin), normalized),
    isWin,
  );
}

/**
 * Join `folder` and a forward-slash relative path `rel`, matching `folder`'s
 * platform separator (backslashes for Windows drive/UNC folders, `/` otherwise).
 * @param {string} folder
 * @param {string} rel
 */
export function joinProjectPath(folder, rel) {
  const cleanRel = rel.replace(/^\/+/, "");
  if (WINDOWS_PATH_RE.test(folder)) {
    const base = folder.replace(/[\\/]+$/, "").replaceAll("/", "\\");
    return `${base}\\${cleanRel.replaceAll("/", "\\")}`;
  }
  const base = folder.replace(/\/+$/, "");
  return `${base}/${cleanRel}`;
}

/**
 * The last name in `folder`, for the toolbar's project label.
 * @param {string} folder
 */
export function folderName(folder) {
  const parts = folder.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? folder;
}
