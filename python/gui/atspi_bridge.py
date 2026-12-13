"""Use the desktop's AT-SPI accessibility bus, not screenshots."""
import argparse,json
import pyatspi

def get_app(pid):
    desktop=pyatspi.Registry.getDesktop(0)
    for app in desktop:
        try:
            if int(app.get_process_id())==pid:return app
        except Exception:continue
    raise RuntimeError('Target app not exposed on AT-SPI accessibility bus')

def info(node,indices):
    return {'id':'.'.join(map(str,indices)), 'name':str(node.name or ''), 'role':str(node.getRoleName())}

def inspect(app):
    rows=[];stack=[(app,[])];skipped=0
    while stack and len(rows)<2000:
        node,indices=stack.pop()
        try:
            rows.append(info(node,indices));stack.extend((node.getChildAtIndex(i),indices+[i]) for i in reversed(range(node.childCount)))
        except Exception:skipped+=1
    return {'controls':rows,'complete':not stack and not skipped,'unreadable':skipped}

def main():
    p=argparse.ArgumentParser();p.add_argument('operation',choices=['inspect','invoke']);p.add_argument('pid',type=int);p.add_argument('--id');p.add_argument('--name');p.add_argument('--role');a=p.parse_args();app=get_app(a.pid)
    if a.operation=='inspect':print(json.dumps(inspect(app)));return
    if not a.id:raise RuntimeError('Specify non-root control from the accessibility tree')
    node=app
    for part in a.id.split('.'):
        if not part.isdigit():raise RuntimeError('Invalid control reference')
        node=node.getChildAtIndex(int(part))
    if str(node.name or '')!=a.name or str(node.getRoleName())!=a.role:raise RuntimeError('Control changed; inspect again')
    if not node.getState().contains(pyatspi.STATE_SHOWING) or not node.getState().contains(pyatspi.STATE_ENABLED):raise RuntimeError('Control not visible/enabled')
    action=node.queryAction();matches=[i for i in range(action.nActions) if action.getName(i).lower() in ('click','press','activate')]
    if len(matches)!=1:raise RuntimeError('No unique native activation action')
    if not action.doAction(matches[0]):raise RuntimeError('Native activation failed')
    print(json.dumps({'invoked':True,'outcomeVerified':False}))
if __name__=='__main__':main()
