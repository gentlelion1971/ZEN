import {createHash, randomUUID} from 'node:crypto';
import type {VisionResult} from './vision.js';

type Capture={id:string;hash:string;expires:number;model:string;answer:string;ocr:boolean;readable:boolean;durationMs:number};

// Camera captures in flight, keyed by capture id. Consecutive captures
// must not lose or cross-wire an earlier attachment that has not been
// submitted yet, so this is a bounded map, not a single slot. Keep the
// original bytes out of the cache. A mismatched or expired capture must
// never fall through to history selection.
const MAX_PENDING_CAPTURES=8;
export class CameraTurn {
  private pending=new Map<string,Capture>();
  remember(base64:string,result:VisionResult,durationMs:number,now=Date.now()){
    const id=randomUUID();
    const ocr=result.visionRefused||!result.description.trim();
    const answer=ocr ? (result.ocrText.trim()
      ? 'I could only extract text from this photo using OCR. It may contain errors.\n\n'+result.ocrText.trim()
      : 'I could not read this photo. Try a clearer, closer shot.') : result.description.trim();
    for(const [key,capture] of this.pending)if(now>=capture.expires)this.pending.delete(key);
    while(this.pending.size>=MAX_PENDING_CAPTURES){
      const oldest=this.pending.keys().next().value;
      if(oldest===undefined)break;
      this.pending.delete(oldest);
    }
    this.pending.set(id,{id,hash:createHash('sha256').update(Buffer.from(base64,'base64')).digest('hex'),
      expires:now+60000,model:result.model,answer,ocr,readable:!ocr||!!result.ocrText.trim(),durationMs});
    return id;
  }
  take(id:string,files:{kind:string;sha256?:string}[],now=Date.now()){
    const capture=this.pending.get(id);
    if(!capture)return;
    this.pending.delete(id);
    if(now>=capture.expires||files.length!==1||files[0].kind!=='image'||
       files[0].sha256!==capture.hash||!capture.answer)return;
    return capture;
  }
}
