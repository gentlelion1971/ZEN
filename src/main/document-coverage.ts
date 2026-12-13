// Lossless partitioning: concatenate all chunks to recover the input exactly.
export function partitionText(text:string, max=1800):string[]{
 if(!Number.isInteger(max)||max<2)throw new Error('Invalid block size');
 const out:string[]=[];let start=0;
 while(start<text.length){let end=Math.min(start+max,text.length);if(end<text.length){const boundary=text.lastIndexOf('\n',end-1);if(boundary>=start+max/2)end=boundary+1;if(/[\uD800-\uDBFF]/.test(text[end-1]))end--;}
 out.push(text.slice(start,end));start=end;}
 return out;
}
