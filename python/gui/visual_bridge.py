"""Local visual fallback for X11 and macOS. No network or model code.
Windows uses the existing Win32 capture adapter. Wayland fails explicitly.
"""
import argparse, base64, io, json, os, subprocess, sys
from PIL import ImageGrab, Image

def call(program, *args):
    return subprocess.check_output([program,*args], timeout=10, text=True).strip()

def capture(pid):
    if sys.platform.startswith('linux'):
        if os.environ.get('XDG_SESSION_TYPE')=='wayland' or not os.environ.get('DISPLAY'):
            raise RuntimeError('Visual automation requires an X11 session; Wayland needs a portal adapter')
        w=call('xdotool','getactivewindow')
        if int(call('xdotool','getwindowpid',w))!=pid: raise RuntimeError('Target process not foreground')
        geom=dict(line.split('=',1) for line in call('xdotool','getwindowgeometry','--shell',w).splitlines() if '=' in line)
        x,y,width,height=[int(geom[k]) for k in ('X','Y','WIDTH','HEIGHT')]
        if width<1 or height<1 or width*height>10000000: raise RuntimeError('Invalid geometry')
        img=ImageGrab.grab(bbox=(x,y,x+width,y+height),xdisplay=os.environ['DISPLAY'])
        handle=w
    elif sys.platform=='darwin':
        import Quartz as Q
        from AppKit import NSWorkspace
        if not Q.CGPreflightScreenCaptureAccess(): raise RuntimeError('Screen Recording permission is required')
        if NSWorkspace.sharedWorkspace().frontmostApplication().processIdentifier()!=pid: raise RuntimeError('Target process not foreground')
        rows=Q.CGWindowListCopyWindowInfo(Q.kCGWindowListOptionOnScreenOnly|Q.kCGWindowListExcludeDesktopElements,Q.kCGNullWindowID)
        w=next((r for r in rows if r.get('kCGWindowOwnerPID')==pid and r.get('kCGWindowLayer')==0 and r['kCGWindowBounds']['Width']>0),None)
        if not w: raise RuntimeError('No foreground window')
        b=w['kCGWindowBounds'];x,y,width,height=[int(b[k]) for k in ('X','Y','Width','Height')];handle=str(w['kCGWindowNumber'])
        if width<1 or height<1 or width*height>10000000: raise RuntimeError('Invalid geometry')
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            f=os.path.join(d,'window.png');subprocess.run(['/usr/sbin/screencapture','-x','-o','-l',handle,f],check=True,timeout=10)
            with Image.open(f) as original: img=original.convert('RGB').resize((width,height))
    else: raise RuntimeError('Unsupported visual bridge platform')
    buf=io.BytesIO();img.save(buf,format='PNG');return dict(left=x,top=y,width=width,height=height,handle=handle,png=base64.b64encode(buf.getvalue()).decode('ascii'))

def click(pid,x,y,handle):
    shot=capture(pid)
    if shot['handle']!=handle or not (shot['left']<=x<shot['left']+shot['width'] and shot['top']<=y<shot['top']+shot['height']):raise RuntimeError('Stale target or coordinates outside target')
    if sys.platform.startswith('linux'):
        if call('xdotool','getactivewindow')!=handle:raise RuntimeError('Foreground changed')
        call('xdotool','mousemove','--sync',str(x),str(y),'click','1')
    else:
        import Quartz as Q
        from AppKit import NSWorkspace
        if not Q.AXIsProcessTrusted():raise RuntimeError('Accessibility permission is required')
        if NSWorkspace.sharedWorkspace().frontmostApplication().processIdentifier()!=pid:raise RuntimeError('Foreground changed')
        for event in (Q.kCGEventLeftMouseDown,Q.kCGEventLeftMouseUp):Q.CGEventPost(Q.kCGHIDEventTap,Q.CGEventCreateMouseEvent(None,event,(x,y),Q.kCGMouseButtonLeft))

def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['capture','click']);p.add_argument('pid',type=int);p.add_argument('--x',type=int);p.add_argument('--y',type=int);p.add_argument('--handle');p.add_argument('--digest');a=p.parse_args()
    if a.action=='capture':print(json.dumps(capture(a.pid)))
    else:
        import hashlib
        shot=capture(a.pid)
        if hashlib.sha256(shot['png'].encode()).hexdigest()!=a.digest:raise RuntimeError('Target screenshot changed; retry grounding')
        click(a.pid,a.x,a.y,a.handle);print(json.dumps({'clicked':True}))
if __name__=='__main__':main()
