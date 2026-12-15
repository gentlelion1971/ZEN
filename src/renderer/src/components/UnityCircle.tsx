export function UnityCircle({degree:n}:{degree:number}) {
  const points=Array.from({length:n},(_,k)=>{
    const angle=2*Math.PI*k/n;
    return {x:Math.cos(angle),y:-Math.sin(angle)};
  });
  return <svg viewBox="-174 -146 348 292" style={{display:'block',width:'100%',maxWidth:430,margin:'auto'}}
    role="img" aria-label={`The ${n} roots of unity in the complex plane`}>
    <g fill="none" stroke="currentColor" opacity=".55">
      <path d="M-145 0H145 M0 -125V125"/>
      <circle r="100"/>
    </g>
    <g fontSize="12" fill="currentColor"><text x="148" y="4">Re</text><text x="6" y="-124">Im</text></g>
    <polygon points={points.map(p=>[100*p.x,100*p.y].join(',')).join(' ')}
      fill="#159bb5" fillOpacity=".12" stroke="#159bb5" strokeWidth="1.7"/>
    {points.map(({x,y},k)=><g key={k}>
      <line x2={100*x} y2={100*y} stroke="#159bb5" strokeDasharray="4 4"/>
      <circle cx={100*x} cy={100*y} r="4.5" fill="#159bb5"/>
      <text x={119*x} y={119*y} dy={Math.abs(y)<0.01?-7:4} fill="currentColor" textAnchor="middle" fontSize="12">
        {k===0?'1':n<=12?Math.round(k*360/n*10)/10+'°':'k'+k}
      </text>
    </g>)}
  </svg>;
}
