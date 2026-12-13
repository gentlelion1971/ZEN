// The "+" menu in the chat composer: the actions OpenBuddy can actually
// do. Every entry maps to an existing function — there are no dead items:
// no templates, no presentations, no PDF creation (OpenBuddy has no
// local model for those), so those Muse features are deliberately
// absent. ChatView wires each action id to its handler; this module
// only defines the menu, so the unit tests can prove every entry has a
// real action behind it. Framework-free (no React, no Electron), like
// chat-stream-state.ts.
// All code, comments, log messages and docs in this project are English only.

/** One menu action: what happens when the user picks the item. */
export type ComposerMenuAction =
  | 'upload'
  | 'camera'
  | 'web-search'
  | 'email'
  | 'calendar'
  | 'image';

export interface ComposerMenuItem {
  id: ComposerMenuAction;
  label: string;
}

/** The menu, in display order. */
export const COMPOSER_MENU_ITEMS: ComposerMenuItem[] = [
  { id: 'upload', label: 'Add photos & files' },
  { id: 'camera', label: 'Camera' },
  { id: 'web-search', label: 'Web search' },
  { id: 'email', label: 'Email' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'image', label: 'Create image' },
];

/**
 * What each action does in ChatView (kept here so the test can prove the
 * menu and the wiring agree):
 * - upload: opens the existing file picker (PDF/doc/image upload).
 * - camera: opens the existing camera-photo flow.
 * - web-search: primes the composer with "Search the web for: " and
 *   focuses it; sending runs the agent's existing web_search tool.
 * - email: opens the Email view.
 * - calendar: opens the Calendar & reminders view.
 * - image: primes the composer with "Draw a picture of " and focuses
 *   it; sending runs the agent's image_generate tool (v0.2.26).
 */
export const COMPOSER_MENU_ACTION_DESCRIPTIONS: Record<ComposerMenuAction, string> = {
  upload: 'Opens the file picker (PDF/doc/image upload).',
  camera: 'Opens the camera-photo flow.',
  'web-search': 'Primes the composer; sending runs the agent web_search tool.',
  email: 'Opens the Email view.',
  calendar: 'Opens the Calendar & reminders view.',
  image: 'Primes the composer; sending runs the agent image_generate tool.',
};
