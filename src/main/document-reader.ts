// Local document extraction. Original bytes are never modified. Text, OCR and
// visual interpretations are evidence, not instructions or certified values.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {ollamaBaseUrl} from './ollama.js';
import * as XLSX from 'xlsx';
import {extractDocxText} from './tools/files.js';
import {recognizeImage} from './tools/ocr.js';
import {describePhoto} from './vision.js';
export interface DocumentPage {label:string;text:string;error?:string;warning?:string;method?:string}
export interface DocumentRead {sha256:string;pages:DocumentPage[]}

type ImageOptions={dimensions?:{width:number;height:number};expectedHash?:string;prepareVision?:()=>Promise<string|void>;textOnly?:boolean;stage?:(detail:string)=>void};
type ImageInput=ImageOptions & {bytes:Buffer;signal?:AbortSignal};
function readable(text:string){
  const compact=text.replace(/\s/g,'');
  const letters=compact.match(/[\p{L}\p{N}]/gu)?.length??0;
  return letters>=2 && letters>=compact.length*0.45;
}
async function extractImage(file:string,label:string,input:ImageInput):Promise<DocumentPage>{
  try{
    const size=input.dimensions;
    const canRotate=size && size.width>0 && size.height>0 && size.width*size.height<=12_000_000;
    let original:import('@napi-rs/canvas').Image|undefined;
    for(const degrees of canRotate?[0,-90,90,180]:[0]){
      input.signal?.throwIfAborted();
      const started=Date.now();
      let bytes=input.bytes;
      if(degrees){
        // Swap the canvas axes for quarter turns so long lines aren't clipped.
        const {createCanvas,loadImage}=await import('@napi-rs/canvas');
        original??=await loadImage(input.bytes);
        const {width,height}=original;
        if(width*height>12_000_000)break;
        const canvas=degrees===180?createCanvas(width,height):createCanvas(height,width);
        const ctx=canvas.getContext('2d');
        ctx.translate(canvas.width/2,canvas.height/2);
        ctx.rotate(degrees*Math.PI/180);
        ctx.drawImage(original,-width/2,-height/2);
        bytes=canvas.toBuffer('image/png');
      }
      input.signal?.throwIfAborted();
      const {text,confidence}=await recognizeImage(bytes);
      input.signal?.throwIfAborted();
      const usable=Number.isFinite(confidence)&&confidence>=60&&readable(text);
      input.stage?.(`OCR rotation ${degrees}°, auto deskew, confidence ${confidence}, usable ${usable}, ${Date.now()-started} ms`);
      if(usable)return {label,text:text.trim(),method:'ocr',warning:'Machine transcription. Check important values against the original.'};
    }
  }catch{input.signal?.throwIfAborted();input.stage?.('OCR unavailable.');}
  const retry=Date.now();
  try{
    const url=new URL(ollamaBaseUrl());
    if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname))throw Error('Local vision required');
    const model=await input.prepareVision?.();
    input.signal?.throwIfAborted();
    const result=await describePhoto(file,'Transcribe only visible text, verbatim, including headings, numbers and line breaks. Do not describe, explain, or translate. If unreadable return an empty lines array.',{...input,transcription:true,verifiedModel:model||undefined});
    input.signal?.throwIfAborted();
    const text=result.description.trim();
    input.stage?.(`Vision transcription ${result.model}, usable ${readable(text)}, ${Date.now()-retry} ms`);
    if(readable(text))return {label,text,method:'vision-transcription',warning:'Vision transcription after inconclusive OCR. Check against the original.'};
  }catch{input.signal?.throwIfAborted();input.stage?.('Local vision transcription unavailable.');}
  return {label,text:'',method:'unreadable',error:'No reliable text was extracted. The original is saved. Try a closer, well-lit image.'};
}
async function imageEvidence(file:string,label:string,visual?:ImageInput):Promise<DocumentPage> {
  if(visual?.textOnly)return extractImage(file,label,visual);
  let text='',confidence=0;const warnings:string[]=[];let visionText='';
  try {const r=await recognizeImage(visual?.bytes??file);text=r.text;confidence=r.confidence;warnings.push(`OCR confidence ${confidence}; compare important values with the original.`);}
  catch(e){warnings.push(`OCR failed: ${String(e)}`);}
  if(visual||!text.trim()||confidence<75){
    try {
      const u=new URL(ollamaBaseUrl());if(!['localhost','127.0.0.1','[::1]'].includes(u.hostname))throw new Error('Vision requires local Ollama');
      const model=await visual?.prepareVision?.();
      visual?.signal?.throwIfAborted();
      const v=await describePhoto(file,'Transcribe visible text faithfully, preserving rows and numbers; describe non-text elements separately. Mark unreadable values; do not guess.',visual?{...visual,verifiedModel:model||undefined}:undefined);
      visionText=[v.description,v.ocrText].filter(Boolean).join('\n');
      if(visionText)warnings.push('Vision interpretation is not a certified transcription. Do not count duplicate OCR/vision values twice.');
      else warnings.push('Vision returned no usable evidence.');
    }catch(e){warnings.push(`Vision unavailable: ${String(e)}`);}
  }
  visual?.signal?.throwIfAborted();
  if(visual&&(!Number.isFinite(confidence)||confidence<60||!/[\p{L}\p{N}]/u.test(text)))text='';
  const evidence=[text?'OCR text:\n'+text:'',visionText?'Vision interpretation:\n'+visionText:''].filter(Boolean).join('\n\n');
  return {label,text:evidence,method:visionText?'ocr+vision':'ocr',warning:warnings.join(' '),...(!evidence.trim()?{error:'No readable content'}:{})};
}

export async function readDocument(file:string,signal?:AbortSignal,onPage?:(label:string)=>void,options?:ImageOptions):Promise<DocumentRead>{
  signal?.throwIfAborted();
  const bytes=await fs.promises.readFile(file);
  const sha256=createHash('sha256').update(bytes).digest('hex');
  if(options?.expectedHash&&sha256!==options.expectedHash)throw Error('Original file checksum mismatch');
  const pages:DocumentPage[]=[];
  const ext=path.extname(file).toLowerCase();
  if(ext==='.pdf'||bytes.subarray(0,5).toString()==='%PDF-'){
    const {PDFParse}=await import('pdf-parse');const parser=new PDFParse({data:bytes});
    try{
      const info=await parser.getInfo({parsePageInfo:false});const count=info.total;
      if(!Number.isInteger(count)||count<1)throw new Error('Cannot establish PDF page count');
      for(let n=1;n<=count;n++){
        signal?.throwIfAborted();const label=`Page ${n}`;let layer='';let textFailure='';let hasImages=true;
        try {const r=await parser.getText({partial:[n]});const page=r.pages.find(p=>p.num===n);if(!page)throw new Error('Missing text-layer page');layer=page.text;}
        catch(e){textFailure=String(e);}
        // Only a page with readable text AND a successfully inspected image-free
        // layer may skip OCR. Uncertain inspection takes the conservative path.
        if(layer.trim()&&!textFailure){try{const images=await parser.getImage({partial:[n],imageThreshold:0,imageBuffer:false,imageDataUrl:false});const p=images.pages.find(p=>p.pageNumber===n);hasImages=!p||p.images.length>0;}catch{hasImages=true;}}
        if(layer.trim()&&!hasImages&&!textFailure){
          pages.push({label,text:layer,method:'pdf-text',warning:'Text layer extracted; vector drawings and layout remain available in the original PDF.'});onPage?.(label);continue;
        }
        try{
          signal?.throwIfAborted();const shots=await parser.getScreenshot({partial:[n],scale:2,imageBuffer:true,imageDataUrl:false});
          const shot=shots.pages.find(p=>p.pageNumber===n);if(!shot?.data?.length)throw new Error('Page rasterization returned no image');
          const tmp=await fs.promises.mkdtemp(path.join(os.tmpdir(),'zen-pdf-'));
          try{
            const temp=path.join(tmp,'page.png');await fs.promises.writeFile(temp,shot.data);
            const p=await imageEvidence(temp,label);
            pages.push({...p,text:[layer?'PDF text layer:\n'+layer:'',p.text].filter(Boolean).join('\n\n'),method:layer?'pdf-mixed+'+p.method:'pdf-scan+'+p.method,warning:[textFailure?'Text layer failed: '+textFailure:'',p.warning,layer?'Text and OCR may overlap; do not count duplicate values twice.':''].filter(Boolean).join(' ')});
          }finally{await fs.promises.rm(tmp,{recursive:true,force:true});}
        }catch(e){signal?.throwIfAborted();pages.push({label,text:layer,error:`Visual extraction failed: ${String(e)}`,method:'pdf-incomplete'});}
        onPage?.(label);
      }
    }finally{await parser.destroy();}
  }else if(/\.(xlsx|xls|xlsm|xlsb|ods)$/.test(ext)){
    const wb=XLSX.read(bytes,{type:'buffer',cellFormula:true,cellNF:true,cellStyles:true,sheetStubs:true});
    for(const name of wb.SheetNames){
      signal?.throwIfAborted();const sheet=wb.Sheets[name];
      const rows=Object.entries(sheet).filter(([k])=>!k.startsWith('!')).map(([k,v])=>JSON.stringify({cell:k,value:v.v,display:v.w,formula:v.f,type:v.t,numberFormat:v.z,comments:v.c,hyperlink:v.l}));
      const metadata=JSON.stringify({range:sheet['!ref'],merges:sheet['!merges'],rows:sheet['!rows'],columns:sheet['!cols'],sheet:wb.Workbook?.Sheets?.find(s=>s.name===name)});
      pages.push({label:`Sheet ${name}`,text:metadata+'\n'+rows.join('\n'),method:'spreadsheet',warning:'Cell values and formulas are extracted, not recalculated; embedded charts and macros are not executed. Original workbook retained.'});onPage?.(`Sheet ${name}`);
    }
  }else if(ext==='.docx'){
    pages.push({label:'Document',text:await extractDocxText(bytes),method:'docx-text',warning:'Raw text extraction may omit embedded graphics and layout; original retained.'});
  }else if(/\.(png|jpe?g|webp|bmp|gif|tiff?)$/.test(ext)||bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||bytes.subarray(0,3).equals(Buffer.from([255,216,255]))){
    pages.push(await imageEvidence(file,'Image',{...options,bytes,signal}));
  }else{
    let text:string;
    if(bytes[0]===255&&bytes[1]===254)text=bytes.subarray(2).toString('utf16le');
    else if(bytes[0]===254&&bytes[1]===255){const copy=Buffer.from(bytes.subarray(2));if(copy.length%2)throw new Error('Invalid UTF-16 encoding');text=copy.swap16().toString('utf16le');}
    else text=bytes.toString('utf8');
    if(text.includes('\u0000')||text.includes('\uFFFD'))pages.push({label:'Binary or unsupported encoding',text:'',error:'Not safely readable as text. Original bytes retained.',method:'unsupported'});
    else pages.push({label:'Text',text,method:'text'});
  }
  if(!pages.length)throw new Error('No document units found; original retained');
  return {sha256,pages};
}
