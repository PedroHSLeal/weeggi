import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  APP_FOLDER_PATH,
  DRAFTS_WIDGETS_PATH,
  LEGACY_DRAFTS_PATH,
  widgetFolderPath,
} from "./app-configs";
import { CliError } from "../models/error";

/** `~/notes` → the absolute path in the user's home. */
export function expandHome(folder: string): string {
  if (folder === "~") return os.homedir();
  if (folder.startsWith("~/") || folder.startsWith("~\\")) {
    return path.join(os.homedir(), folder.slice(2));
  }
  return folder;
}

/**
 * The folder a drafts widget shows: the one chosen in its settings
 * (`folder`), or its own `widgets/drafts/<id>/`.
 */
export function draftsFolder(widgetId: string, chosen?: string): string {
  return chosen ? expandHome(chosen) : widgetFolderPath("drafts", widgetId);
}

/**
 * The drafts in `folder`: its files with an extension, not hidden ones and
 * not sub-folders (a chosen folder can hold anything).
 */
export async function listDrafts(folder: string): Promise<string[]> {
  const entries = await fs.readdir(folder, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && !e.name.startsWith(".") && e.name.includes("."))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
}

/**
 * File I/O for the drafts of one drafts widget: in its own folder, or in the
 * folder chosen in its settings (which is never created or trashed).
 */
export function draftService(widgetId: string, chosenFolder?: string) {
  const folder = draftsFolder(widgetId, chosenFolder);

  async function getDraftsFiles() {
    if (!chosenFolder) await fs.mkdir(folder, { recursive: true });
    return listDrafts(folder);
  }

  async function writeDraft(fileName: string, content: string) {
    if (!chosenFolder) await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, fileName), content, {
      encoding: "utf8",
    });
  }

  async function readDraft(fileName: string) {
    return await fs.readFile(path.join(folder, fileName), { encoding: "utf8" });
  }

  async function deleteDraft(fileName: string) {
    await fs.rm(path.join(folder, fileName));
  }

  return { folder, getDraftsFiles, writeDraft, readDraft, deleteDraft };
}

const SAFE_NAME = /^(?!\.{1,2}$)[\w.\- ]+$/;

/**
 * `weeggi -e <file>` or `weeggi -e <widgetId>/<file>`: copies a draft into
 * `destination`. A bare name is searched in every drafts widget's folder (and
 * the not-yet-migrated legacy folder); an ambiguous name is an error that
 * lists the qualified names to use instead.
 */
export async function exportDraft(query: string, destination: string) {
  const parts = query.split(/[\\/]/);
  if (parts.length > 2 || !parts.every((p) => SAFE_NAME.test(p))) {
    throw new CliError(
      `invalid draft '${query}': use <file> or <widget id>/<file>`,
    );
  }

  const fileName = parts.at(-1)!;
  const widgetId = parts.length === 2 ? parts[0] : undefined;

  const chosen = await chosenFolders();
  const candidates = widgetId
    ? [{ label: widgetId, folder: draftsFolder(widgetId, chosen.get(widgetId)) }]
    : await draftFolders(chosen);

  const matches = [];
  for (const candidate of candidates) {
    if (await fs.exists(path.join(candidate.folder, fileName))) {
      matches.push(candidate);
    }
  }

  if (matches.length === 0) {
    throw new CliError(`the draft '${query}' does not exist`);
  }
  if (matches.length > 1) {
    const tabs = await widgetTabNames();
    const found = matches
      .map((m) =>
        tabs.has(m.label) ? `${m.label} (${tabs.get(m.label)} tab)` : m.label,
      )
      .join(", ");
    throw new CliError(
      `the draft '${fileName}' exists in more than one drafts widget (${found}); use -e ${matches[0]!.label}/${fileName}`,
    );
  }

  await fs.copyFile(
    path.join(matches[0]!.folder, fileName),
    path.join(destination, fileName),
  );
}

/**
 * Widget id → tab name, read from layout.json without validating it (only
 * used to make the ambiguity message friendlier).
 */
async function widgetTabNames(): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  try {
    const layout = JSON.parse(
      await fs.readFile(path.join(APP_FOLDER_PATH, "layout.json"), "utf-8"),
    );
    for (const tab of layout.tabs ?? []) {
      for (const widget of tab.widgets ?? []) {
        if (typeof widget.id === "string" && typeof tab.name === "string") {
          names.set(widget.id, tab.name);
        }
      }
    }
  } catch {
    // No or unreadable layout: plain ids.
  }
  return names;
}

/**
 * Drafts widget id → the folder chosen in its settings (or in the global
 * drafts defaults of settings.json), read without validating them.
 */
async function chosenFolders(): Promise<Map<string, string>> {
  const folders = new Map<string, string>();
  let globalFolder: unknown;
  try {
    const settings = JSON.parse(
      await fs.readFile(path.join(APP_FOLDER_PATH, "settings.json"), "utf-8"),
    );
    globalFolder = settings?.widgets?.drafts?.folder;
  } catch {
    // No or unreadable settings: no global folder.
  }
  try {
    const layout = JSON.parse(
      await fs.readFile(path.join(APP_FOLDER_PATH, "layout.json"), "utf-8"),
    );
    for (const tab of layout.tabs ?? []) {
      for (const widget of tab.widgets ?? []) {
        const folder = widget?.settings?.folder ?? globalFolder;
        if (widget.type === "drafts" && typeof widget.id === "string" && typeof folder === "string" && folder) {
          folders.set(widget.id, folder);
        }
      }
    }
  } catch {
    // No or unreadable layout: own folders only.
  }
  return folders;
}

/** Every drafts widget's folder (chosen or own), each folder once. */
async function draftFolders(chosen: Map<string, string>) {
  const folders: { label: string; folder: string }[] = [];
  const seen = new Set<string>();
  const add = (label: string, folder: string) => {
    const key = path.resolve(folder);
    if (seen.has(key)) return;
    seen.add(key);
    folders.push({ label, folder });
  };

  if (await fs.exists(DRAFTS_WIDGETS_PATH)) {
    const entries = await fs.readdir(DRAFTS_WIDGETS_PATH, {
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        add(entry.name, draftsFolder(entry.name, chosen.get(entry.name)));
      }
    }
  }
  for (const [id, folder] of chosen) add(id, expandHome(folder));

  if (await fs.exists(LEGACY_DRAFTS_PATH)) {
    // Listed last so the ambiguity hint always suggests a real widget id.
    add("old drafts folder", LEGACY_DRAFTS_PATH);
  }

  return folders;
}
