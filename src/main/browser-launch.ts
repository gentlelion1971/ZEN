import path from 'node:path';
import { promisify } from 'node:util';
import { execFile, spawn } from './background-process.js';
import { applicationLabel, classifyOpenTarget } from './open-target.js';
import type { LocalApplication } from './application-registry.js';

const run = promisify(execFile);
const browsers = [
  { name: 'Microsoft Edge', aliases: ['Edge', 'msedge', 'Microsoft Edge Web Browser'], exe: 'msedge.exe' },
  { name: 'Google Chrome', aliases: ['Chrome'], exe: 'chrome.exe' },
  { name: 'Mozilla Firefox', aliases: ['Firefox', 'Firefox Web Browser'], exe: 'firefox.exe' },
  { name: 'Chromium', aliases: ['Chromium Web Browser'], exe: 'chromium.exe' },
  { name: 'Brave Browser', aliases: ['Brave'], exe: 'brave.exe' },
  { name: 'Safari', aliases: [], exe: 'safari.exe' },
  { name: 'Vivaldi', aliases: [], exe: 'vivaldi.exe' },
  { name: 'Opera', aliases: [], exe: 'opera.exe' },
];
const key = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[ -]/g, '');
export function browserIdentity(label: string) {
  return browsers.find(b => [b.name, b.exe, ...b.aliases].some(n => key(n) === key(label)));
}
export function defaultBrowser(label: string) {
  return ['defaultbrowser', 'browser', 'webbrowser', 'defaultwebbrowser'].includes(key(label));
}

// Host-owned mapping for the same known homepages accepted by native proposals.
// Revalidate at every dispatch boundary; a proposal does not authorize a URL.
const homePages = new Map([
  ['amazon','https://www.amazon.com/'],
  ['google','https://www.google.com/'],
  ['youtube','https://www.youtube.com/'],
  ['wikipedia','https://www.wikipedia.org/'],
  ['github','https://github.com/'],
]);
for(const target of [...homePages.values()]){
  const host=new URL(target).hostname;
  homePages.set(host,target);
  if(host.startsWith('www.'))homePages.set(host.slice(4),target);
}
// Words that describe a site rather than naming one. A model proposal
// quoting one of these has not bound a destination.
const genericSiteWords=new Set(['web','website','site','shop','shopping','store','browser','online','page','home','homepage','search','internet','app','link','url']);
export function boundHomepage(request:string,site?:string):string|undefined {
  if(/https?:\/\//i.test(request)||request.includes('@'))return;
  const labels=[...request.matchAll(/[a-z0-9]+(?:[.-][a-z0-9]+)*/gi)];
  const matches=labels.filter(label=>homePages.has(label[0].toLowerCase()));
  if(matches.length===1&&!labels.some(label=>label[0].includes('.')&&label!==matches[0])){
    const match=matches[0], label=match[0].toLowerCase(), start=match.index!;
    // A bare hostname with a path, port, query, or fragment is not a
    // homepage request. Require a complete URL rather than discarding it.
    if(!/[\\/:]/.test(request[start-1]??'')&&!/[\\/:?#]/.test(request[start+label.length]??'')){
      if(site===undefined||site.toLowerCase()===label)return homePages.get(label);
    }
  }
  // General named-site binding: the model selected navigation and quoted
  // a site brand that appears verbatim as a token in the current request.
  // The host binds that brand to its .com homepage, the same resolution a
  // browser address bar performs. A brand the user did not name, a generic
  // word, or a second dotted hostname in the request never binds.
  if(site===undefined)return;
  const quoted=site.trim().toLowerCase().replace(/^www\./,'').replace(/\.com$/,'');
  if(!/^[a-z0-9][a-z0-9-]{1,62}$/.test(quoted)||genericSiteWords.has(quoted))return;
  const tokens=labels.map(label=>label[0].toLowerCase());
  const named=tokens.some(token=>token===quoted||token===quoted+'.com'||token==='www.'+quoted+'.com');
  if(!named)return;
  if(tokens.some(token=>token.includes('.')&&token!==quoted+'.com'&&token!=='www.'+quoted+'.com'))return;
  const start=request.toLowerCase().indexOf(quoted);
  if(/[\\/:]/.test(request[start-1]??''))return;
  // A path, port, query or fragment after the named host is not a homepage
  // request; require the complete URL instead of discarding the suffix.
  const rest=request.slice(start+quoted.length).replace(/^\.com/i,'');
  if(/^[\\/:?#]/.test(rest))return;
  return `https://www.${quoted}.com/`;
}

// Host-side named-site detection for a request that itself names the site
// ("... on walmart.com", "... on walmart"): a bare hostname token, or a
// known homepage brand, binds to that homepage. Used to offer site search
// and to recognize shopping tasks; destination validation for a proposed
// action still goes through boundHomepage/validateBrowserArguments.
export function namedSiteHomepage(request:string):string|undefined {
  const known=boundHomepage(request);
  if(known)return known;
  if(/https?:\/\//i.test(request)||request.includes('@'))return;
  const hosts=[...request.matchAll(/\b(?:www\.)?([a-z0-9][a-z0-9-]{1,62})\.com\b/gi)]
    .map(m=>m[1].toLowerCase()).filter(brand=>!genericSiteWords.has(brand));
  if(new Set(hosts).size!==1)return;
  return boundHomepage(request,hosts[0]);
}

export class UnrequestedBrowser extends Error {
  constructor() {
    super('I didn’t open anything. I can explain concepts, translate text, analyze photos, draw pictures, and help with desktop tasks. To open a website, include its full URL.');
  }
}

// Validate the arguments of an already selected single action. A literal URL or
// named browser lost by the planner must never turn into a default-browser open.
export function validateBrowserArguments(request: string, application?: string, target?: string) {
  const literals = request.match(/https?:\/\/[^\s<>"'，。]+/gi) ?? [];
  if (target && !literals.length) {
    // A homepage target is bound only when it is the known homepage for a
    // site named in the request, or the exact .com homepage of the brand
    // token the user named. Any other destination is a substitution.
    const host=/^https:\/\/www\.([a-z0-9][a-z0-9-]{1,62})\.com\/$/.exec(target)?.[1];
    if (boundHomepage(request)!==target && (!host || boundHomepage(request,host)!==target))
      throw new UnrequestedBrowser();
  }
  if (literals.length) {
    if (literals.length !== 1 || !target) throw Error('Preserve the exact single URL as computer_open target.');
    const literal = literals[0];
    if (literal !== target && literal.replace(/[.,!?;)]+$/, '') !== target)
      throw Error('The website target differs from the requested URL.');
  }
  const labels = request.replace(/https?:\/\/\S+/gi, ' ');
  if (application && defaultBrowser(application) && !target && !/\bbrowser\b|浏览器|瀏覽器/i.test(labels))
    throw new UnrequestedBrowser();
  validateBrowserChoice(labels,application);
}

export function validateBrowserChoice(labels:string,application?:string) {
  for (const b of browsers) {
    const explicit = [b.name, b.exe, ...b.aliases].some(n =>
      new RegExp('\\b' + n.replace('.', '\\.') + '\\b', 'i').test(labels));
    if (!explicit && application && browserIdentity(application) === b) throw new UnrequestedBrowser();
    if (explicit && (!application || browserIdentity(application) !== b))
      throw Error('Preserve the explicitly named browser in application: ' + b.name);
  }
}

export function browserCommand(label: string, apps: LocalApplication[], url?: string) {
  const browser = browserIdentity(applicationLabel(label));
  if (!browser) throw Error('Unsupported named browser. No default browser was substituted.');
  const args: string[] = [];
  if (url !== undefined) {
    const target = classifyOpenTarget(url);
    if (target.kind !== 'website') throw Error('Browser navigation requires an HTTP(S) URL.');
    args.push(target.value);
  }
  const candidates = apps.filter(a => {
    if (a.kind === 'exe') return path.win32.isAbsolute(a.target)
      && path.win32.basename(a.target).toLowerCase() === browser.exe;
    if (browserIdentity(a.name) !== browser) return false;
    if (a.kind === 'macApp') return a.target.startsWith('/') && a.target.endsWith('.app');
    return a.kind === 'desktop' && a.target.startsWith('/') && a.target.endsWith('.desktop') && (!url || a.acceptsUrls);
  });
  // App Paths and Desktop shortcuts often register the same Windows binary.
  const matches = [...new Map(candidates.map(a => [a.kind === 'exe' ? a.target.toLowerCase() : a.target, a])).values()];
  if (matches.length !== 1) throw Error(browser.name + ' is unavailable or ambiguous. No other browser was launched.');
  const app = matches[0];
  if (app.kind === 'exe') return { application: browser.name, file: app.target, args, direct: true };
  if (app.kind === 'macApp') return { application: browser.name, file: 'open', args: ['-a', app.target, ...args], direct: false };
  return { application: browser.name, file: 'gio', args: ['launch', app.target, ...args], direct: false };
}

export async function launchBrowser(label: string, apps: LocalApplication[], url?: string, signal?: AbortSignal) {
  const { application, file, args, direct } = browserCommand(label, apps, url);
  signal?.throwIfAborted();
  try {
    if (direct) {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(file, args, { stdio: 'ignore', windowsHide: false });
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(); });
      });
    } else {
      await run(file, args, { timeout: 10000, signal });
    }
  } catch {
    // A native error may include private URL arguments.
    throw Error('The operating system could not launch ' + application + '.');
  }
  return { ok: true, data: url
    ? { application, status: 'navigation requested', navigationVerified: false }
    : { application, status: 'launch requested', urlProvided: false } };
}
