export interface VisualObservation {handle:string;png:string;left:number;top:number;width:number;height:number;}
export interface VisualWorkflowAdapter {observe():Promise<VisualObservation>;locate(shot:VisualObservation,target:string):Promise<{x:number;y:number}>;click(shot:VisualObservation,point:{x:number;y:number}):Promise<void>;settle():Promise<void>;}
export function validateVisualTargets(value:unknown):string[]{if(!Array.isArray(value)||value.length<1||value.length>8||value.some(s=>typeof s!=='string'||!s.trim()||s.length>200))throw Error('Provide 1–8 explicit, approved visual targets');return value as string[];}
export async function executeVisualWorkflow(
  targets: unknown, adapter: VisualWorkflowAdapter, signal?: AbortSignal, progress?: (msg: string) => void,
) {
  const steps = [...validateVisualTargets(targets)];
  const completed: {target: string; stateChanged: boolean}[] = [];
  const report = (status: 'partial' | 'cancelled' | 'actions-sent', error?: string) => ({
    status, completed, requested: steps.length, remaining: steps.slice(completed.length),
    outcomeVerified: false, error,
  });
  let initial: string | undefined;
  for (const target of steps) {
    try {
      signal?.throwIfAborted();
      const before = await adapter.observe();
      signal?.throwIfAborted();
      initial ??= before.handle;
      if (!initial || before.handle !== initial) throw Error('Target window changed');
      if (!before.png || ![before.left,before.top,before.width,before.height].every(Number.isSafeInteger)
          || before.width <= 0 || before.height <= 0) throw Error('Invalid observation');
      const point = await adapter.locate(before, target);
      if (!Number.isSafeInteger(point.x) || !Number.isSafeInteger(point.y)
          || point.x < before.left || point.x >= before.left + before.width
          || point.y < before.top || point.y >= before.top + before.height) throw Error('Invalid click coordinates');
      signal?.throwIfAborted();
      const fresh = await adapter.observe();
      if (fresh.handle !== before.handle || fresh.png !== before.png || fresh.left !== before.left ||
          fresh.top !== before.top || fresh.width !== before.width || fresh.height !== before.height) {
        throw Error('Window changed since grounding; stopped before click');
      }
      signal?.throwIfAborted();
      await adapter.click(fresh, point);
      const sent = {target, stateChanged: false};
      completed.push(sent);
      signal?.throwIfAborted();
      await adapter.settle();
      signal?.throwIfAborted();
      const after = await adapter.observe();
      signal?.throwIfAborted();
      if (after.handle !== initial || !after.png) throw Error('Target window changed after click');
      sent.stateChanged = before.png !== after.png;
      if (!sent.stateChanged) throw Error('No visible change after action');
      progress?.(`Visual step ${completed.length}/${steps.length}: ${target}`);
    } catch (e) {
      return report(signal?.aborted ? 'cancelled' : 'partial', String(e));
    }
  }
  return report('actions-sent');
}
