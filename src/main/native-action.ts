import { applicationLabel, classifyOpenTarget } from './open-target.js';
import { validateBrowserArguments } from './browser-launch.js';

// The semantic planner selects a typed action. Validate its arguments before dispatch.
export const nativeActions = ['computer_launch_app', 'computer_open', 'computer_mouse_move'] as const;
export interface NativeAction { name: typeof nativeActions[number]; application?: string; target?: string; x?: number; y?: number; }
export function parseNativeAction(value: unknown, request?: string): NativeAction | undefined {
  if (value === undefined || value === null) return;
  const a = value as NativeAction;
  if (!a || !nativeActions.includes(a.name)) throw Error('Invalid native action');
  if (a.name === 'computer_mouse_move') {
    if (!Number.isSafeInteger(a.x) || !Number.isSafeInteger(a.y)) throw Error('Invalid native action arguments');
    return { name: a.name, x: a.x, y: a.y };
  }
  const application = a.application === undefined ? undefined : applicationLabel(a.application);
  if (a.target !== undefined) {
    const target = classifyOpenTarget(a.target);
    if (target.kind === 'website') {
      if (request !== undefined) validateBrowserArguments(request, application, target.value);
      return { name: 'computer_open', target: target.value, ...(application && { application }) };
    }
    if (application || a.name === 'computer_launch_app') throw Error('A browser application requires a website target.');
    if (target.kind === 'document') return { name: a.name, target: target.value };
    if (request !== undefined) validateBrowserArguments(request, target.value);
    return { name: 'computer_launch_app', application: target.value };
  }
  if (!application || a.name !== 'computer_launch_app') throw Error('Invalid native action arguments');
  if (request !== undefined) validateBrowserArguments(request, application);
  return { name: a.name, application };
}
export const nativeActionSchema = {
  type: 'object', additionalProperties: false, required: ['name'],
  properties: {
    name: { enum: nativeActions },
    application: { type: 'string', description: 'Installed application name. For computer_open include the named browser alongside the full URL.' },
    target: { type: 'string', description: 'Existing document path or exact HTTP(S) URL with query and fragment.' },
    x: { type: 'integer' }, y: { type: 'integer' },
  },
};
