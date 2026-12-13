// The model selects this read-only calculator. Parse only its mathematical
// argument and never evaluate user code or use an assistant-supplied exponent.
export function unityAnswer(text:string, diagram:boolean, recent?:()=>{role:string;content:string}[]):string|null {
  const equations=(s:string)=>[...s.matchAll(/\b([xz])\s*\^\s*(?:\{(\d+)\}|(\d+))\s*=\s*1(?![\w.]|\s*[+*/-])/gi)];
  let matches=equations(text);
  if(!matches.length && diagram && !/[=^]/.test(text)){
    const previous=recent?.().filter(m=>m.role==='user').at(-1);
    if(previous)matches=equations(previous.content);
  }
  if(matches.length!==1)return null;
  const [,variable,braced,plain]=matches[0];
  const n=Number(braced??plain);
  if(n<2||n>24)return null;
  const roots=n===3
    ? String.raw`$1$, $\frac{-1+i\sqrt{3}}{2}$ and $\frac{-1-i\sqrt{3}}{2}$`
    : String.raw`$${variable}_k=e^{2\pi i k/${n}}$, for $k=0,\ldots,${n-1}$`;
  const result=`The complex roots of $${variable}^{${n}}=1$ are ${roots}.\n\nThey lie on the unit circle, spaced $${360%n===0?360/n:'360/'+n}^\\circ$ apart.`;
  return diagram ? result+'\n\n```unity-circle\n'+n+'\n```' : result;
}
