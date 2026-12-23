import * as vscode from 'vscode';
import { AuthManager } from './auth';
import { UserInfo } from './types';
import { statusMeta } from './status';

export interface HomeCallbacks {
  openProblem: (value: string) => Promise<void>;
  openLogin: () => void;
  logout: () => Promise<void>;
  openUrl: (url: string) => void;
  openProfile: () => void;
  openSettings: () => void;
  openMessages: () => void;
  openMyHome: () => void;
  openLearning: () => void;
  openUser: (uid: string, username: string) => void;
  openSubmission: (submitId: number) => void;
  cleanAccepted: () => void;
  onChange?: () => void;
}

function esc(s: any): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function diffLabel(d: any): string {
  switch (Number(d)) {
    case 1: return '简单';
    case 2: return '中等';
    case 3: return '困难';
    default: return '未分类';
  }
}
function pctStr(n: any, t: number): string {
  if (!t) return '0%';
  return (((Number(n) || 0) / t) * 100).toFixed(2) + '%';
}
function statsTip(p: any): string {
  const t = Number(p.total) || 0;
  let s = '难度：' + diffLabel(p.difficulty);
  if (t > 0) {
    s += '\nAC ' + pctStr(p.ac, t) + '\nPAC ' + pctStr(p.pa, t) + '\nWA ' + pctStr(p.wa, t) + '\nTLE ' + pctStr(p.tle, t) + '\nMLE ' + pctStr(p.mle, t) +
      '\nRE ' + pctStr(p.re, t) + '\nPE ' + pctStr(p.pe, t) + '\nCE ' + pctStr(p.ce, t) + '\nSE ' + pctStr(p.se, t) + '\n共 ' + t + ' 次提交';
  } else {
    s += '\n暂无提交统计';
  }
  return s;
}
function probItemView(p: any) {
  return { id: p.problemId, title: p.title, difficulty: Number(p.difficulty) || 0, dlabel: diffLabel(p.difficulty), tip: statsTip(p), ac: false as boolean };
}

export class HomeViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'nuaaOjHome';
  private view: vscode.WebviewView | undefined;
  private problemsCache: any[] | undefined;
  private problemsKeyword = '';
  private trainingsCache: any[] | undefined;

  constructor(
    private auth: AuthManager,
    private extensionUri: vscode.Uri,
    private cb: HomeCallbacks,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage(async (m) => {
      try {
        await this.onMessage(m);
      } catch (e: any) {
        this.view?.webview.postMessage({ type: 'error', text: e?.message ?? String(e) });
      }
    });
    const sub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('nuaaOj.tabs')) this.postTabs();
    });
    view.onDidDispose(() => sub.dispose());
  }

  refresh(): void {
    this.problemsCache = undefined;
    this.trainingsCache = undefined;
    this.postState();
    this.postTabs();
    void this.updateHomeworkBadge();
    this.view?.webview.postMessage({ type: 'reload' });
  }

  /** Refresh exactly the list currently visible in the active tab. */
  private async refreshTab(tab: string, keyword: string, statusMode?: string): Promise<void> {
    if (!this.view) return;
    this.view.webview.postMessage({ type: 'refreshStart', tab });
    try {
      if (tab === 'home') {
        await this.sendHome();
      } else if (tab === 'status') {
        if (statusMode === 'self') await this.sendSelfTests({ onlyMine: false, status: '', page: 1, size: 20 });
        else await this.sendStatus({ onlyMine: false, status: '', page: 1, size: 30 });
      } else if (tab === 'rank') {
        await this.sendRank({ kind: 'acm', page: 1, size: 30, search: '' });
      } else if (tab === 'my') {
        this.view.webview.postMessage({ type: 'data', tab: 'my', payload: this.userBrief(this.auth.currentUser) });
      } else if (tab === 'contests') {
        this.contestsCache = undefined;
        if (this.contestId) await this.sendContestProblems(this.contestId);
        else await this.sendContests();
      } else {
        await this.sendTab(tab, keyword);
      }
    } finally {
      this.view?.webview.postMessage({ type: 'refreshDone', tab });
    }
  }

  postState(): void {
    if (!this.view) return;
    const u = this.auth.currentUser;
    this.view.webview.postMessage({ type: 'state', loggedIn: !!u, user: this.userBrief(u) });
  }

  private enabledTabs(): string[] {
    const all = ['home', 'problems', 'trainings', 'contests', 'homework', 'status', 'rank', 'my'];
    const cfg = vscode.workspace.getConfiguration('nuaaOj');
    const filtered = all.filter((t) => cfg.get<boolean>(`tabs.${t}`, true));
    return filtered.length ? filtered : all;
  }

  postTabs(): void {
    if (!this.view) return;
    this.view.webview.postMessage({ type: 'tabs', tabs: this.enabledTabs() });
  }

  focusSearch(): void {
    this.view?.show?.(true);
    this.view?.webview.postMessage({ type: 'focusSearch' });
  }

  private userBrief(u?: UserInfo): any {
    if (!u) return null;
    return { nickname: u.nickname || u.username, username: u.username, school: u.school || '', signature: u.signature || '', roles: u.roleList || [] };
  }

  private async onMessage(m: any): Promise<void> {
    switch (m?.type) {
      case 'ready':
        this.postState();
        this.postTabs();
        void this.updateHomeworkBadge();
        break;
      case 'tab':
        await this.sendTab(m.tab, String(m.keyword ?? ''));
        break;
      case 'search':
        await this.sendTab('problems', String(m.keyword ?? ''));
        break;
      case 'expandTraining':
        await this.sendTrainingProblems(Number(m.tid));
        break;
      case 'status':
        await this.sendStatus(m);
        break;
      case 'rank':
        await this.sendRank(m);
        break;
      case 'selfTests':
        await this.sendSelfTests(m);
        break;
      case 'home':
        await this.sendHome();
        break;
      case 'openUrl':
        this.cb.openUrl(String(m.url));
        break;
      case 'openProfile':
        this.cb.openProfile();
        break;
      case 'openSettings':
        this.cb.openSettings();
        break;
      case 'openMessages':
        this.cb.openMessages();
        break;
      case 'openMyHome':
        this.cb.openMyHome();
        break;
      case 'openLearning':
        this.cb.openLearning();
        break;
      case 'openUser':
        this.cb.openUser(String(m.uid || ''), String(m.username || ''));
        break;
      case 'openSubmission':
        this.cb.openSubmission(Number(m.submitId));
        break;
      case 'cleanAccepted':
        this.cb.cleanAccepted();
        break;
      case 'openProblem':
        await this.cb.openProblem(String(m.value));
        break;
      case 'openContest':
        await this.openContest(Number(m.cid));
        break;
      case 'contestBack':
        this.contestId = 0;
        await this.sendContests();
        break;
      case 'contestSubmissions':
        await this.sendContestSubmissions({
          cid: Number(m.cid || this.contestId),
          page: Number(m.page) || 1,
          size: Number(m.size) || 30,
          onlyMine: !!m.onlyMine,
          status: m.status == null ? '' : String(m.status),
        });
        break;
      case 'contestRank':
        await this.sendContestRank({
          cid: Number(m.cid || this.contestId),
          page: Number(m.page) || 1,
          size: Number(m.size) || 30,
          search: String(m.search || ''),
        });
        break;
      case 'contestAnnouncements':
        await this.sendContestAnnouncements({
          cid: Number(m.cid || this.contestId),
          page: Number(m.page) || 1,
          size: Number(m.size) || 20,
        });
        break;
      case 'login':
        this.cb.openLogin();
        break;
      case 'logout':
        await this.cb.logout();
        this.refresh();
        break;
      case 'refreshTab':
        await this.refreshTab(String(m.tab || 'home'), String(m.keyword ?? ''), String(m.statusMode || 'formal'));
        break;
      case 'refresh':
        this.refresh();
        break;
    }
  }

  private async sendTab(tab: string, keyword: string): Promise<void> {
    if (!this.view) return;
    if (tab === 'problems') {
      const data = await this.getProblems(keyword);
      this.view.webview.postMessage({ type: 'data', tab: 'problems', keyword, payload: data });
    } else if (tab === 'trainings') {
      const data = await this.getTrainings();
      this.view.webview.postMessage({ type: 'data', tab: 'trainings', payload: data });
    } else if (tab === 'contests') {
      if (this.contestId) await this.sendContestProblems(this.contestId);
      else await this.sendContests();
    } else if (tab === 'homework') {
      const data = await this.getHomework();
      this.view.webview.postMessage({ type: 'data', tab: 'homework', payload: data });
    } else if (tab === 'my') {
      this.view.webview.postMessage({ type: 'data', tab: 'my', payload: this.userBrief(this.auth.currentUser) });
    } else if (tab === 'status') {
      await this.sendStatus({ onlyMine: false, status: '' });
    } else if (tab === 'rank') {
      await this.sendRank({ kind: 'acm', page: 1, size: 30, search: '' });
    } else if (tab === 'home') {
      await this.sendHome();
    }
  }

  private async sendHome(): Promise<void> {
    if (!this.view) return;
    if (!(await this.auth.ensureLoggedIn(false))) {
      this.view.webview.postMessage({ type: 'home', payload: { needLogin: true } });
      return;
    }
    const payload: any = {};
    try {
      payload.rank = await this.auth.api.getRecent7ACRank();
    } catch (e: any) {
      payload.rankError = e?.message ?? String(e);
    }
    try {
      payload.stats = await this.auth.api.getLastWeekSubmissionStatistics(false);
    } catch (e: any) {
      payload.statsError = e?.message ?? String(e);
    }
    try {
      payload.recent = await this.auth.api.getRecentUpdatedProblemList();
    } catch (e: any) {
      payload.recentError = e?.message ?? String(e);
    }
    this.view.webview.postMessage({ type: 'home', payload });
  }

  private async sendRank(f: any): Promise<void> {
    if (!this.view) return;
    const kind = f?.kind === 'oi' ? 'oi' : 'acm';
    const page = Math.max(1, Number(f?.page) || 1);
    const size = [15, 30, 50, 100].includes(Number(f?.size)) ? Number(f?.size) : 30;
    const search = String(f?.search ?? '').trim();
    const filters = { kind, page, size, search };
    if (!(await this.auth.ensureLoggedIn(false))) {
      this.view.webview.postMessage({ type: 'rank', payload: { needLogin: true, items: [], total: 0, page, size, pages: 0 }, filters });
      return;
    }
    try {
      const res = await this.auth.api.getUserRank({ limit: size, currentPage: page, type: kind === 'oi' ? 1 : 0, searchUser: search || undefined });
      const offset = size * (page - 1);
      const items = (res.records || []).map((r: any, i: number) => ({
        rank: offset + i + 1,
        uid: r.uid,
        username: r.username,
        nickname: r.nickname,
        signature: r.signature,
        titleName: r.titleName,
        titleColor: r.titleColor,
        ac: r.ac,
        total: r.total,
        score: r.score,
      }));
      const total = res.total || 0;
      const pages = (res as any).pages || Math.max(1, Math.ceil(total / size));
      this.view.webview.postMessage({ type: 'rank', payload: { items, total, page, size, pages }, filters });
    } catch (e: any) {
      this.view.webview.postMessage({ type: 'rank', payload: { error: e?.message ?? String(e), items: [], total: 0, page, size, pages: 0 }, filters });
    }
  }

  private baseUrl(): string {
    return vscode.workspace.getConfiguration('nuaaOj').get<string>('baseUrl', 'https://oj.nuaa.edu.cn').replace(/\/+$/, '');
  }

  private async sendSelfTests(f: any): Promise<void> {
    if (!this.view) return;
    const onlyMine = !!f?.onlyMine;
    const status = f?.status ?? '';
    const page = Math.max(1, Number(f?.page) || 1);
    const size = [15, 30, 50, 100].includes(Number(f?.size)) ? Number(f?.size) : 20;
    const filters = { onlyMine, status, page, size };
    if (!(await this.auth.ensureLoggedIn(false))) {
      this.view.webview.postMessage({ type: 'selfTests', payload: { needLogin: true, items: [], total: 0, page, size, pages: 0 }, filters });
      return;
    }
    try {
      const res = await this.auth.api.getSelfTests({
        page,
        limit: size,
        scope: onlyMine ? 'mine' : 'all',
        status: status === '' || status == null ? undefined : Number(status),
      });
      const items = (res.records || []).map((r: any) => ({
        submitId: r.submit_id,
        displayPid: r.display_pid,
        title: r.title,
        status: r.status,
        statusLabel: r.status_label,
        time: r.time,
        memory: r.memory,
        language: r.language,
        submitTime: r.submit_time || r.completed_at,
        username: r.username,
        uid: r.uid,
      }));
      const total = res.total || 0;
      const pages = (res as any).pages || Math.max(1, Math.ceil(total / size));
      this.view.webview.postMessage({ type: 'selfTests', payload: { items, total, page, size, pages }, filters });
    } catch (e: any) {
      this.view.webview.postMessage({ type: 'selfTests', payload: { error: e?.message ?? String(e), items: [], total: 0, page, size, pages: 0 }, filters });
    }
  }

  private async sendStatus(f: any): Promise<void> {
    if (!this.view) return;
    const onlyMine = !!f?.onlyMine;
    const status = f?.status ?? '';
    const page = Math.max(1, Number(f?.page) || 1);
    const size = [15, 30, 50, 100].includes(Number(f?.size)) ? Number(f?.size) : 15;
    const filters = { onlyMine, status, page, size };
    if (!(await this.auth.ensureLoggedIn(false))) {
      this.view.webview.postMessage({ type: 'status', payload: { needLogin: true, items: [], total: 0, page, size, pages: 0 }, filters });
      return;
    }
    try {
      const res = await this.auth.api.getSubmissionList({
        limit: size,
        currentPage: page,
        onlyMine,
        status: status === '' || status == null ? undefined : Number(status),
      });
      const items = (res.records || []).map((r: any) => {
        const st = statusMeta(r.status);
        return {
          submitId: r.submitId,
          username: r.username,
          uid: r.uid,
          displayPid: r.displayId ?? r.displayPid ?? r.pid,
          title: r.title,
          statusShort: st.short,
          statusName: st.name,
          statusColor: st.color,
          time: r.time,
          memory: r.memory,
          language: r.language,
          submitTime: r.submitTime,
          url: `${this.baseUrl()}/submission-detail/${r.submitId}`,
        };
      });
      const total = res.total || 0;
      const pages = (res as any).pages || Math.max(1, Math.ceil(total / size));
      this.view.webview.postMessage({ type: 'status', payload: { items, total, page, size, pages }, filters });
    } catch (e: any) {
      this.view.webview.postMessage({ type: 'status', payload: { error: e?.message ?? String(e), items: [], total: 0, page, size, pages: 0 }, filters });
    }
  }

  private mapProblemItem(p: any, st: number | undefined): any {
    const sm = statusMeta(st === undefined ? -10 : st);
    return {
      id: p.problemId,
      title: p.title,
      difficulty: Number(p.difficulty) || 0,
      dlabel: diffLabel(p.difficulty),
      tip: statsTip(p),
      ac: st === 0,
      attempted: st !== undefined && st !== -10,
      statusShort: sm.short,
      statusColor: sm.color,
    };
  }

  /** Load the full problem list once and cache it (with the user's status). */
  private async fetchAllProblems(): Promise<any[]> {
    if (this.problemsCache) return this.problemsCache;
    const size = 500;
    let page = 1;
    let pages = 1;
    const all: any[] = [];
    do {
      const res = await this.auth.api.getProblemList({ currentPage: page, limit: size });
      all.push(...(res.records || []));
      pages = res.pages || 1;
      page++;
    } while (page <= pages && page <= 50);
    const stMap = await this.fetchStatusMap(all.map((p: any) => p.pid));
    const items = all.map((p: any) => this.mapProblemItem(p, stMap.get(Number(p.pid))));
    this.problemsCache = items;
    this.problemsKeyword = '';
    return items;
  }

  private async getProblems(keyword: string): Promise<any> {
    if (!(await this.auth.ensureLoggedIn(false))) return { needLogin: true, items: [], total: 0 };
    const kwRaw = (keyword || '').trim();
    const kw = kwRaw.toLowerCase();
    if (!kw) {
      try {
        const items = await this.fetchAllProblems();
        return { items, total: items.length };
      } catch (e: any) {
        return { error: e?.message ?? String(e), items: [], total: 0 };
      }
    }
    // 1) Search the local cache first (instant, no network).
    let cache = this.problemsCache;
    if (!cache) {
      try {
        cache = await this.fetchAllProblems();
      } catch {
        /* fall through to server search */
      }
    }
    if (cache && cache.length) {
      const local = cache.filter((i: any) => String(i.id).toLowerCase().includes(kw) || String(i.title || '').toLowerCase().includes(kw));
      if (local.length) return { items: local, total: local.length, local: true };
    }
    // 2) Fall back to a server-side search only when the cache has no match.
    try {
      const size = 500;
      let page = 1;
      let pages = 1;
      const all: any[] = [];
      do {
        const res = await this.auth.api.getProblemList({ currentPage: page, limit: size, keyword: kwRaw });
        all.push(...(res.records || []));
        pages = res.pages || 1;
        page++;
      } while (page <= pages && page <= 50);
      const stMap = await this.fetchStatusMap(all.map((p: any) => p.pid));
      const items = all.map((p: any) => this.mapProblemItem(p, stMap.get(Number(p.pid))));
      return { items, total: items.length, local: false };
    } catch (e: any) {
      return { error: e?.message ?? String(e), items: [], total: 0 };
    }
  }

  private async fetchStatusMap(pids: any[]): Promise<Map<number, number | undefined>> {
    const map = new Map<number, number | undefined>();
    const ids = Array.from(new Set(pids.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0)));
    const chunk = 300;
    for (let i = 0; i < ids.length; i += chunk) {
      try {
        const res = await this.auth.api.getUserProblemStatus(ids.slice(i, i + chunk));
        for (const k of Object.keys(res || {})) {
          const v: any = (res as any)[k];
          const st = v && typeof v === 'object' ? v.status : v;
          map.set(Number(k), st === null || st === undefined ? undefined : Number(st));
        }
      } catch {
        /* ignore */
      }
    }
    return map;
  }

  private async getTrainings(): Promise<any> {
    if (!(await this.auth.ensureLoggedIn(false))) return { needLogin: true, items: [] };
    if (this.trainingsCache) return { items: this.trainingsCache };
    try {
      const page = await this.auth.api.getTrainingList({ currentPage: 1, limit: 500 });
      const items = (page.records || []).map((t: any) => ({ tid: t.id, title: t.title, count: t.problemCount, category: t.categoryName || '' }));
      this.trainingsCache = items;
      return { items };
    } catch (e: any) {
      return { error: e?.message ?? String(e), items: [] };
    }
  }

  private async sendTrainingProblems(tid: number): Promise<void> {
    if (!this.view) return;
    try {
      const probs = await this.auth.api.getTrainingProblemList(tid);
      // Use exactly the same data source as 自由练习 (problem list + user status) so the
      // status and submission statistics are identical and never 0 just because the
      // training record itself has no aggregate stats.
      const all = await this.getProblems('');
      const byId = new Map<string, any>((all.items || []).map((i: any) => [String(i.id), i]));
      const items = probs.map((p: any) => {
        const m = byId.get(String(p.problemId));
        return {
          id: p.problemId,
          title: m ? m.title : p.title,
          difficulty: m ? m.difficulty : Number(p.difficulty) || 0,
          dlabel: m ? m.dlabel : diffLabel(p.difficulty),
          tip: m ? m.tip : statsTip(p),
          ac: m ? m.ac : false,
          attempted: m ? m.attempted : false,
          statusShort: m ? m.statusShort : '',
          statusColor: m ? m.statusColor : '',
          value: `training/${tid}/problem/${p.problemId}`,
        };
      });
      this.view.webview.postMessage({ type: 'trainingProblems', tid, items });
    } catch (e: any) {
      this.view.webview.postMessage({ type: 'trainingProblems', tid, error: e?.message ?? String(e), items: [] });
    }
  }

  // ---- Contests -------------------------------------------------------------
  private contestsCache: any[] | undefined;
  private contestId = 0;

  private async getContests(): Promise<any> {
    if (!(await this.auth.ensureLoggedIn(false))) return { needLogin: true, items: [] };
    if (this.contestsCache) return { items: this.contestsCache };
    try {
      const page = await this.auth.api.getContestList({ currentPage: 1, limit: 100 });
      const items = (page.records || []).map((c: any) => ({
        id: Number(c.id),
        title: String(c.title || ''),
        type: Number(c.type) || 0,
        status: Number(c.status) || 0,
        auth: Number(c.auth) || 0,
        description: String(c.description || ''),
        startTime: c.startTime || '',
        endTime: c.endTime || '',
        count: c.count,
      }));
      this.contestsCache = items;
      return { items };
    } catch (e: any) {
      return { error: e?.message ?? String(e), items: [] };
    }
  }

  private async sendContests(): Promise<void> {
    if (!this.view) return;
    this.contestId = 0;
    this.contestsCache = undefined;
    this.view.webview.postMessage({ type: 'data', tab: 'contests', payload: await this.getContests() });
  }

  private async sendContestProblems(cid: number, contest?: any): Promise<void> {
    if (!this.view) return;
    // The refresh path and tab re-entry call this without a contest object.
    // Fetch it here so type/status/startTime never fall back to NaN/已结束/时间待定.
    if (!contest) {
      try {
        contest = await this.auth.api.getContestInfo(cid);
      } catch {
        /* keep null; rank still renders */
      }
    }
    try {
      const probs = await this.auth.api.getContestProblems(cid, true);
      const pids = (probs || []).map((p: any) => Number(p.pid)).filter((n) => Number.isFinite(n) && n > 0);
      const stMap = new Map<number, any>();
      if (pids.length) {
        try {
          const res = await this.auth.api.getUserProblemStatus(pids, true, cid, undefined, true);
          for (const k of Object.keys(res || {})) {
            const v: any = (res as any)[k];
            stMap.set(Number(k), v && typeof v === 'object' ? v.status : v);
          }
        } catch {
          /* status is optional; contest list must still open */
        }
      }
      const items = (probs || []).map((p: any) => {
        const st = stMap.get(Number(p.pid));
        const meta = st === undefined || st === null ? undefined : statusMeta(Number(st));
        return {
          id: String(p.displayId),
          title: String(p.displayTitle || p.title || ''),
          ac: Number(st) === 0,
          attempted: st !== undefined && st !== null && Number(st) !== -10,
          statusShort: meta?.short || '',
          statusColor: meta?.color || '',
          value: `contest/${cid}/problem/${p.displayId}`,
        };
      });
      let submissions: any = null;
      let rank: any = null;
      try {
        submissions = await this.fetchContestSubmissions(cid, 1, 30, false, '');
      } catch (e: any) {
        submissions = { error: e?.message ?? String(e), items: [], total: 0, page: 1, size: 30, pages: 0 };
      }
      try {
        rank = await this.fetchContestRank(cid, 1, 30, '');
      } catch (e: any) {
        rank = { error: e?.message ?? String(e), items: [], total: 0, page: 1, size: 30, pages: 0 };
      }
      let announcements: any = null;
      try {
        announcements = await this.fetchContestAnnouncements(cid, 1, 20);
      } catch (e: any) {
        announcements = { error: e?.message ?? String(e), items: [], total: 0, page: 1, size: 20, pages: 0 };
      }
      this.view.webview.postMessage({ type: 'contestProblems', cid, contest: contest || null, items, submissions, rank, announcements });
    } catch (e: any) {
      this.view.webview.postMessage({ type: 'contestProblems', cid, error: e?.message ?? String(e), items: [] });
    }
  }

  private async fetchContestSubmissions(cid: number, page: number, size: number, onlyMine: boolean, status: string): Promise<any> {
    const res: any = await this.auth.api.getContestSubmissionList({
      limit: size,
      currentPage: page,
      onlyMine,
      status: status === '' || status == null ? undefined : Number(status),
      completeProblemID: true,
      contestID: cid,
      beforeContestSubmit: false,
      containsEnd: true,
    });
    const items = (res.records || []).map((r: any) => {
      const st = statusMeta(r.status);
      return {
        submitId: r.submitId,
        username: r.username,
        uid: r.uid,
        displayPid: r.displayId ?? r.displayPid ?? r.pid,
        title: r.title,
        statusShort: st.short,
        statusName: st.name,
        statusColor: st.color,
        score: r.score,
        time: r.time,
        memory: r.memory,
        length: r.length,
        language: r.language,
        judger: r.judger,
        submitTime: r.submitTime,
      };
    });
    const total = Number(res.total) || 0;
    return { items, total, page, size, pages: (res as any).pages || Math.max(1, Math.ceil(total / size)) };
  }

  private async fetchContestRank(cid: number, page: number, size: number, search: string): Promise<any> {
    const res: any = await this.auth.api.getContestRank({
      cid,
      currentPage: page,
      limit: size,
      keyword: search || undefined,
      forceRefresh: false,
      removeStar: false,
      containsEnd: true,
    });
    const offset = size * (page - 1);
    const items = (res.records || []).map((r: any, i: number) => ({
      rank: r.rank == null ? offset + i + 1 : r.rank,
      uid: r.uid,
      username: r.username,
      nickname: r.nickname,
      realname: r.realname,
      school: r.school,
      avatar: r.avatar,
      ac: r.ac,
      total: r.total,
      score: r.totalScore ?? r.score,
      totalTime: r.totalTime,
      submissionInfo: r.submissionInfo,
    }));
    const total = Number(res.total) || 0;
    return { items, total, page, size, pages: (res as any).pages || Math.max(1, Math.ceil(total / size)) };
  }

  private async fetchContestAnnouncements(cid: number, page: number, size: number): Promise<any> {
    const res: any = await this.auth.api.getContestAnnouncements(cid, page, size);
    const items = (res.records || []).map((a: any) => ({
      id: a.id,
      title: a.title,
      content: a.content,
      username: a.username,
      gmtCreate: a.gmtCreate ? new Date(a.gmtCreate).toLocaleString() : '',
    }));
    const total = Number(res.total) || 0;
    return { items, total, page, size, pages: (res as any).pages || Math.max(1, Math.ceil(total / size)) };
  }

  private async sendContestAnnouncements(f: any): Promise<void> {
    if (!this.view) return;
    const cid = Number(f?.cid) || this.contestId;
    const page = Math.max(1, Number(f?.page) || 1);
    const size = [10, 20, 50].includes(Number(f?.size)) ? Number(f?.size) : 20;
    try {
      const payload = await this.fetchContestAnnouncements(cid, page, size);
      this.view.webview.postMessage({ type: 'contestAnnouncements', cid, payload, filters: { page, size } });
    } catch (e: any) {
      this.view.webview.postMessage({ type: 'contestAnnouncements', cid, payload: { error: e?.message ?? String(e), items: [], total: 0, page, size, pages: 0 }, filters: { page, size } });
    }
  }

  private async sendContestSubmissions(f: any): Promise<void> {
    if (!this.view) return;
    const cid = Number(f?.cid) || this.contestId;
    const page = Math.max(1, Number(f?.page) || 1);
    const size = [15, 30, 50, 100].includes(Number(f?.size)) ? Number(f?.size) : 30;
    const onlyMine = !!f?.onlyMine;
    const status = String(f?.status ?? '');
    try {
      const payload = await this.fetchContestSubmissions(cid, page, size, onlyMine, status);
      this.view.webview.postMessage({ type: 'contestSubmissions', cid, payload, filters: { page, size, onlyMine, status } });
    } catch (e: any) {
      this.view.webview.postMessage({ type: 'contestSubmissions', cid, payload: { error: e?.message ?? String(e), items: [], total: 0, page, size, pages: 0 }, filters: { page, size, onlyMine, status } });
    }
  }

  private async sendContestRank(f: any): Promise<void> {
    if (!this.view) return;
    const cid = Number(f?.cid) || this.contestId;
    const page = Math.max(1, Number(f?.page) || 1);
    const size = [15, 30, 50, 100].includes(Number(f?.size)) ? Number(f?.size) : 30;
    const search = String(f?.search ?? '').trim();
    try {
      const payload = await this.fetchContestRank(cid, page, size, search);
      this.view.webview.postMessage({ type: 'contestRank', cid, payload, filters: { page, size, search } });
    } catch (e: any) {
      this.view.webview.postMessage({ type: 'contestRank', cid, payload: { error: e?.message ?? String(e), items: [], total: 0, page, size, pages: 0 }, filters: { page, size, search } });
    }
  }

  private async openContest(cid: number): Promise<void> {
    if (!this.view) return;
    if (!(await this.auth.ensureLoggedIn(false))) {
      this.view.webview.postMessage({ type: 'data', tab: 'contests', payload: { needLogin: true, items: [] } });
      return;
    }
    try {
      const info = await this.auth.api.getContestInfo(cid);
      let access = Number(info.auth) === 0;
      if (!access) {
        const a = await this.auth.api.getContestAccess(cid);
        access = !!a?.access;
      }
      if (!access && Number(info.auth) !== 0) {
        const pwd = await vscode.window.showInputBox({
          password: true,
          ignoreFocusOut: true,
          prompt: `请输入「${info.title || '测验'}」的比赛密码`,
          placeHolder: '比赛密码',
        });
        if (pwd === undefined) {
          await this.sendContests();
          return;
        }
        try {
          await this.auth.api.registerContest(cid, pwd);
        } catch (e: any) {
          vscode.window.showErrorMessage(`进入测验失败：${e?.message ?? String(e)}`);
          await this.sendContests();
          return;
        }
      }
      this.contestId = cid;
      await this.sendContestProblems(cid, info);
    } catch (e: any) {
      vscode.window.showErrorMessage(`进入测验失败：${e?.message ?? String(e)}`);
      await this.sendContests();
    }
  }

  /** Build the raw chapter list used by both the homework tab and its tab badge. */
  private collectHomeworkChapters(d: any): any[] {
    const kp = d?.knowledge_problems || {};
    const prog = d?.student_progress || {};
    const current = d?.course?.current_topic;
    const stages: any[] = Array.isArray(d?.stages) ? d.stages : [];
    const chapters: any[] = [];
    const seen = new Set<string>();
    const add = (name: string, label: string, hw: any[], pr: any[]) => {
      const pp = prog[name] || {};
      chapters.push({
        label,
        current: current === name,
        pass: Number(pp.homework_pass ?? hw.filter((x: any) => x.ac).length),
        total: Number(pp.homework_total ?? hw.length),
        practicePass: Number(pp.exercise_pass ?? pr.filter((x: any) => x.ac).length),
        practiceTotal: Number(pp.exercise_total ?? pr.length),
        homework: hw,
        practice: pr,
      });
    };
    for (const st of stages) {
      const name = st?.name || st?.id;
      if (!name || seen.has(name)) continue;
      const hw = (kp[name]?.homework as any[]) || [];
      const pr = (kp[name]?.practice as any[]) || [];
      if (!hw.length && !pr.length) continue;
      seen.add(name);
      add(name, st.label || name, hw, pr);
    }
    for (const name of Object.keys(kp)) {
      if (seen.has(name)) continue;
      const hw = (kp[name]?.homework as any[]) || [];
      const pr = (kp[name]?.practice as any[]) || [];
      if (!hw.length && !pr.length) continue;
      const label = hw[0]?.knowledge_sources?.[0]?.label || pr[0]?.knowledge_sources?.[0]?.label || name;
      add(name, label, hw, pr);
    }
    return chapters;
  }

  /** red = 有作业未完成；yellow = 作业完成但练习未完成；空 = 全部完成。 */
  private homeworkBadgeState(chapters: any[]): 'red' | 'yellow' | '' {
    let homeworkPending = false;
    let practicePending = false;
    for (const c of chapters) {
      const hwTotal = Number(c.total) || 0;
      const hwPass = Number(c.pass) || 0;
      const prTotal = Number(c.practiceTotal) || 0;
      const prPass = Number(c.practicePass) || 0;
      if (hwTotal > 0 && hwPass < hwTotal) homeworkPending = true;
      if (prTotal > 0 && prPass < prTotal) practicePending = true;
    }
    return homeworkPending ? 'red' : practicePending ? 'yellow' : '';
  }

  private postHomeworkBadge(state: 'red' | 'yellow' | ''): void {
    this.view?.webview.postMessage({ type: 'homeworkBadge', state });
  }

  /** Lightweight badge refresh — one learning-map request, no full problem-list fetch. */
  private async updateHomeworkBadge(): Promise<void> {
    if (!this.view) return;
    try {
      if (!(await this.auth.ensureLoggedIn(false))) {
        this.postHomeworkBadge('');
        return;
      }
      const u: any = this.auth.currentUser;
      const uid = vscode.workspace.getConfiguration('nuaaOj').get<string>('recommendation.userId', '') || u?.username || '';
      if (!uid) {
        this.postHomeworkBadge('');
        return;
      }
      const d = await this.auth.api.getLearningMap(uid);
      this.postHomeworkBadge(this.homeworkBadgeState(this.collectHomeworkChapters(d)));
    } catch {
      // A background badge must not replace the visible tab with an error; the active tab
      // reports connection problems in its own content.
      this.postHomeworkBadge('');
    }
  }

  private async getHomework(): Promise<any> {
    if (!(await this.auth.ensureLoggedIn(false))) return { needLogin: true, chapters: [] };
    try {
      const u: any = this.auth.currentUser;
      const uid = vscode.workspace.getConfiguration('nuaaOj').get<string>('recommendation.userId', '') || u?.username || '';
      if (!uid) return { chapters: [] };
      const d = await this.auth.api.getLearningMap(uid);
      const chapters = this.collectHomeworkChapters(d);
      // Completion (ac/attempted) comes from the course/homework data itself (learning-map);
      // submission statistics (tooltip) are enriched from the same problem data as 自由练习.
      const allProblems = await this.getProblems('');
      const statById = new Map<string, any>((allProblems.items || []).map((i: any) => [String(i.id), i]));
      const mapProb = (p: any) => {
        const m = statById.get(String(p.problem_id));
        return {
          id: p.problem_id,
          title: m ? m.title : p.title,
          difficulty: m ? m.difficulty : Number(p.difficulty) || 0,
          dlabel: m ? m.dlabel : diffLabel(p.difficulty),
          tip: m ? m.tip : '',
          ac: !!p.ac,
          attempted: !!p.attempted || (m ? !!m.attempted : false),
          statusShort: p.ac ? 'AC' : m && m.attempted ? m.statusShort : p.attempted ? '未完成' : '',
          statusColor: p.ac ? '#67c23a' : m && m.attempted ? m.statusColor : '#f56c6c',
        };
      };
      for (const c of chapters) {
        c.homework = (c.homework || []).map(mapProb);
        c.practice = (c.practice || []).map(mapProb);
      }
      this.postHomeworkBadge(this.homeworkBadgeState(chapters));
      return { chapters, course: d?.course?.course_name || '' };
    } catch (e: any) {
      return { error: e?.message ?? String(e), chapters: [] };
    }
  }

  private html(webview: vscode.Webview): string {
    const nonce = Array.from({ length: 24 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<style>
 html,body{height:100%;}
 body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-sideBar-background,var(--vscode-editor-background));margin:0;padding:0;font-size:13px;display:flex;flex-direction:column;height:100vh;}
 .tabs{display:flex;flex-wrap:wrap;gap:2px;padding:6px 6px 0;border-bottom:1px solid var(--vscode-panel-border);position:sticky;top:0;background:inherit;z-index:2;}
 .tab{flex:1;min-width:60px;text-align:center;font-family:inherit;font-size:12.5px;padding:7px 4px;border:none;border-bottom:2px solid transparent;background:transparent;color:var(--vscode-descriptionForeground);cursor:pointer;}
 .tab.active{color:var(--vscode-foreground);border-bottom-color:var(--vscode-focusBorder);font-weight:600;}
 .tab.has-dot-red::after,.tab.has-dot-yellow::after{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;margin-left:4px;vertical-align:middle;}
 .tab.has-dot-red::after{background:#f56c6c;} .tab.has-dot-yellow::after{background:#e6a23c;}
 .refresh-btn{flex:0 0 34px;min-width:34px;align-self:center;margin:0 2px;padding:5px 0;border:1px solid var(--vscode-panel-border);border-radius:4px;background:transparent;color:var(--vscode-foreground);font-family:inherit;font-size:15px;line-height:1;cursor:pointer;}
 .refresh-btn:hover{background:rgba(127,127,127,.18);}
 .refresh-btn:disabled{opacity:.55;cursor:default;}
 .body{flex:1;overflow-y:auto;overflow-x:hidden;padding:8px 8px 30px;}
 input.search{width:100%;box-sizing:border-box;padding:6px 8px;margin:2px 0 8px;border-radius:4px;border:1px solid var(--vscode-input-border,var(--vscode-panel-border));background:var(--vscode-input-background);color:var(--vscode-input-foreground);}
 .item{padding:5px 6px;border-radius:4px;cursor:pointer;display:flex;gap:6px;align-items:center;white-space:nowrap;overflow:hidden;}
 .item:hover{background:rgba(127,127,127,.14);}
 .item .t{overflow:hidden;text-overflow:ellipsis;flex:1;}
 .contest-card{border:1px solid var(--vscode-panel-border);border-radius:8px;padding:10px;margin:8px 0;display:flex;flex-direction:column;gap:5px;}
 .contest-filters{display:flex;flex-direction:column;gap:5px;margin:4px 0 6px;}
 .filter-row{display:flex;align-items:center;gap:5px;flex-wrap:wrap;}
 .filter-label{font-size:11px;color:var(--vscode-descriptionForeground);min-width:28px;}
 .filter-chip{font-family:inherit;font-size:11px;padding:2px 7px;border-radius:9px;border:1px solid var(--vscode-panel-border);background:transparent;color:var(--vscode-foreground);cursor:pointer;}
 .filter-chip.active{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border-color:transparent;}
 .filter-count{font-size:11px;color:var(--vscode-descriptionForeground);}
 .contest-card .ctitle{font-weight:700;font-size:13px;}
 .contest-card .cmeta{font-size:11px;color:var(--vscode-descriptionForeground);line-height:1.45;}
 .contest-card .crow{display:flex;gap:6px;align-items:center;flex-wrap:wrap;}
 .cbtn{align-self:flex-start;font-family:inherit;font-size:12px;padding:4px 10px;border:1px solid var(--vscode-button-border,var(--vscode-panel-border));border-radius:4px;background:var(--vscode-button-background);color:var(--vscode-button-foreground);cursor:pointer;}
 .cbtn:disabled{opacity:.55;cursor:default;}
  .contest-progress{height:6px;background:rgba(127,127,127,.25);border-radius:4px;overflow:hidden;margin:2px 0 4px;}
  .contest-progress-fill{height:100%;background:var(--vscode-progressBar-background,#0a84ff);}
  .contest-countdown{font-variant-numeric:tabular-nums;color:var(--vscode-textLink-foreground,#0a84ff);}
  .contest-intro,.contest-announcement-content{font-size:12.5px;line-height:1.65;white-space:pre-wrap;word-break:break-word;padding:8px;border:1px solid var(--vscode-panel-border);border-radius:6px;background:rgba(127,127,127,.04);}
 .id{color:var(--vscode-descriptionForeground);font-size:11.5px;}
 .ok{color:#67c23a;font-weight:700;}
 .diff{font-size:10px;padding:0 5px;border-radius:8px;color:#fff;flex:none;}
 .diff.d1{background:#67c23a;} .diff.d2{background:#e6a23c;} .diff.d3{background:#f56c6c;} .diff.d0{background:#909399;}
 .muted{color:var(--vscode-descriptionForeground);}
 .folder{padding:6px;font-weight:600;cursor:pointer;display:flex;gap:6px;align-items:center;}
 .folder:hover{background:rgba(127,127,127,.1);}
 .children{padding-left:12px;}
 .badge{margin-left:auto;font-size:11px;color:var(--vscode-descriptionForeground);}
 .loginbox{padding:24px 16px;text-align:center;}
 .loginbtn{display:inline-block;width:100%;box-sizing:border-box;padding:12px;font-size:15px;font-weight:700;color:#fff;background:#0a84ff;border:none;border-radius:8px;cursor:pointer;box-shadow:0 2px 8px rgba(10,132,255,.4);}
 .loginbtn:hover{background:#0a74e0;}
 .card{border:1px solid var(--vscode-panel-border);border-radius:8px;padding:14px;margin-bottom:12px;display:flex;gap:12px;align-items:center;}
 .avatar-mini{width:52px;height:52px;border-radius:50%;background:rgba(10,132,255,.25);display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:700;flex:none;}
 .menu{border:1px solid var(--vscode-panel-border);border-radius:8px;overflow:hidden;}
 .mrow{display:flex;align-items:center;padding:12px 14px;cursor:pointer;border-bottom:1px solid var(--vscode-panel-border);}
 .mrow:last-child{border-bottom:none;}
 .mrow:hover{background:rgba(127,127,127,.12);}
 .mlabel{flex:1;font-size:13.5px;} .mchev{color:var(--vscode-descriptionForeground);font-size:16px;}
 .micon{width:24px;flex:none;display:inline-flex;justify-content:center;align-items:center;font-size:15px;line-height:1;}
 .card .name{font-size:16px;font-weight:700;}
 .card .row{margin-top:6px;color:var(--vscode-descriptionForeground);}
 .btn{font-family:inherit;font-size:12.5px;padding:5px 12px;border-radius:4px;border:1px solid var(--vscode-panel-border);background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground);cursor:pointer;margin-top:10px;}
 .err{color:#f56c6c;padding:8px;}
 .empty{padding:14px;color:var(--vscode-descriptionForeground);}
 .sech{font-weight:700;font-size:13px;margin:14px 0 6px;border-left:3px solid var(--vscode-focusBorder);padding-left:7px;}
 .hchart{border:1px solid var(--vscode-panel-border);border-radius:6px;padding:6px 8px;margin-bottom:4px;}
 .filters{display:flex;gap:8px;align-items:center;margin:2px 0 8px;flex-wrap:wrap;min-width:0;width:100%;box-sizing:border-box;}
 .filters .search{min-width:0;}
 .filters select{font-family:inherit;font-size:12px;padding:3px 6px;border-radius:4px;background:var(--vscode-dropdown-background);color:var(--vscode-dropdown-foreground);border:1px solid var(--vscode-dropdown-border,var(--vscode-panel-border));}
 .filters label{display:flex;align-items:center;gap:4px;font-size:12px;cursor:pointer;color:var(--vscode-descriptionForeground);}
 .table-wrap{width:100%;overflow-x:auto;margin-bottom:4px;}
 .table-wrap table{width:max-content;min-width:100%;}
 table{border-collapse:collapse;width:100%;font-size:12px;}
 th,td{border-bottom:1px solid var(--vscode-panel-border);padding:5px 4px;text-align:left;white-space:nowrap;}
 th{font-weight:600;}
 tr:hover{background:rgba(127,127,127,.12);}
 a.runid{color:var(--vscode-textLink-foreground);cursor:pointer;text-decoration:underline;}
 a.plink{color:var(--vscode-textLink-foreground);cursor:pointer;text-decoration:none;} a.plink:hover{text-decoration:underline;}
 .pill{display:inline-block;color:#fff;border-radius:8px;padding:0 6px;font-size:10.5px;font-weight:700;}
 .pager{display:flex;flex-wrap:wrap;gap:4px;align-items:center;justify-content:center;margin:10px 0 4px;}
 .pg{font-family:inherit;font-size:12px;min-width:26px;padding:2px 6px;border-radius:4px;border:1px solid var(--vscode-panel-border);background:transparent;color:var(--vscode-foreground);cursor:pointer;}
 .pg:hover{background:rgba(127,127,127,.18);}
 .pg.active{background:#0a84ff;border-color:#0a84ff;color:#fff;font-weight:700;}
 .pg:disabled{opacity:.4;cursor:default;}
 .pgdots{padding:0 2px;color:var(--vscode-descriptionForeground);}
 .rchart{border:1px solid var(--vscode-panel-border);border-radius:6px;padding:8px 10px;margin-bottom:8px;overflow:hidden;}
 .rtip{position:fixed;z-index:99999;display:none;padding:4px 8px;border-radius:4px;font-size:12px;pointer-events:none;white-space:nowrap;max-width:92vw;overflow:hidden;text-overflow:ellipsis;background:var(--vscode-editorHoverWidget-background,#252526);color:var(--vscode-editorHoverWidget-foreground,#fff);border:1px solid var(--vscode-panel-border);box-shadow:0 2px 8px rgba(0,0,0,.4);}
 .rlegend{font-size:11px;color:var(--vscode-descriptionForeground);margin-top:2px;}
 .rrow{display:flex;gap:6px;align-items:center;margin:3px 0;font-size:11.5px;min-width:0;}
 .rname{width:76px;flex:0 0 76px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--vscode-descriptionForeground);}
 .rbars{flex:1;display:flex;gap:6px;align-items:center;min-width:0;}
 .rbarwrap{flex:1;display:flex;align-items:center;gap:4px;min-width:0;}
 .rbar{height:9px;border-radius:4px;flex:0 1 auto;min-width:2px;}
 .rbarval{font-size:10px;color:var(--vscode-descriptionForeground);flex:none;min-width:24px;text-align:right;}
</style></head><body>
<div class="tabs">
 <button class="tab active" data-tab="home">首页</button>
 <button class="tab" data-tab="problems">自由练习</button>
 <button class="tab" data-tab="trainings">课内实验</button>
 <button class="tab" data-tab="contests">测验</button>
 <button class="tab" data-tab="homework">作业</button>
 <button class="tab" data-tab="status">状态</button>
 <button class="tab" data-tab="rank">排名</button>
 <button class="tab" data-tab="my">我的</button>
 <button class="refresh-btn" id="btn-refresh-list" title="刷新当前列表" aria-label="刷新当前列表">↻</button>
</div>
<div class="body" id="content"><div class="empty">加载中…</div></div>
<script nonce="${nonce}">
 const vscode = acquireVsCodeApi();
 let activeTab = 'home';
 let problemKeyword = '';
 let state = { loggedIn:false, user:null };
 const content = document.getElementById('content');
 function appendTable(tbl){ const wrap=el('div','table-wrap'); wrap.appendChild(tbl); content.appendChild(wrap); }
 const el = (tag, cls, txt) => { const e=document.createElement(tag); if(cls) e.className=cls; if(txt!==undefined) e.textContent=txt; return e; };
 function esc(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
 const rtip=document.createElement('div'); rtip.className='rtip'; document.body.appendChild(rtip);
 function attachTips(root){ if(!root||!root.querySelectorAll) return; root.querySelectorAll('[data-tip]').forEach(function(el){ el.addEventListener('mousemove',function(e){ rtip.textContent=el.getAttribute('data-tip'); rtip.style.display='block'; var w=rtip.offsetWidth||0, h=rtip.offsetHeight||0; var vw=(window&&window.innerWidth)||(document.documentElement&&document.documentElement.clientWidth)||9999; var vh=(window&&window.innerHeight)||(document.documentElement&&document.documentElement.clientHeight)||9999; var x=e.clientX+12; if(x+w>vw-6) x=e.clientX-w-12; if(x<4) x=4; var y=e.clientY+12; if(y+h>vh-6) y=e.clientY-h-12; if(y<4) y=4; rtip.style.left=x+'px'; rtip.style.top=y+'px'; }); el.addEventListener('mouseleave',function(){ rtip.style.display='none'; }); }); }

 document.querySelectorAll('.tab').forEach((b)=>b.addEventListener('click',()=>{ activeTab=b.getAttribute('data-tab'); if(activeTab==='status') statusMode='formal'; if(activeTab==='problems') problemKeyword=''; setActive(); content.innerHTML='<div class="empty">加载中…</div>'; vscode.postMessage({type:'tab', tab:activeTab}); }));
 const refreshListBtn = document.getElementById('btn-refresh-list');
 let refreshTimer = null;
 function refreshStart(){
   if(!refreshListBtn) return;
   refreshListBtn.disabled = true;
   refreshListBtn.title = '正在刷新…';
   content.innerHTML = '<div class="empty">刷新中…</div>';
   clearTimeout(refreshTimer);
   refreshTimer = setTimeout(finishRefresh, 15000);
 }
 function finishRefresh(){
   if(!refreshListBtn || !refreshListBtn.disabled) return;
   clearTimeout(refreshTimer);
   refreshListBtn.disabled = false;
   refreshListBtn.title = '刷新当前列表';
 }
 if (refreshListBtn) refreshListBtn.addEventListener('click', function(){
   if(refreshListBtn.disabled) return;
   refreshStart();
   vscode.postMessage({type:'refreshTab', tab:activeTab, keyword:problemKeyword, statusMode:statusMode});
 });
 function setActive(){ document.querySelectorAll('.tab').forEach((b)=>b.classList.toggle('active', b.getAttribute('data-tab')===activeTab)); }
 function setHomeworkBadge(state){ const b=document.querySelector('.tab[data-tab="homework"]'); if(!b) return; b.classList.toggle('has-dot-red', state==='red'); b.classList.toggle('has-dot-yellow', state==='yellow'); }
 function applyTabs(tabs){ const list=Array.isArray(tabs)&&tabs.length?tabs:['home','problems','trainings','contests','homework','status','rank','my']; const set={}; list.forEach(function(t){set[t]=1;}); document.querySelectorAll('.tab').forEach(function(b){ const t=b.getAttribute('data-tab'); if(t) b.style.display = set[t] ? '' : 'none'; }); if(!set[activeTab]){ activeTab=list[0]; setActive(); vscode.postMessage({type:'tab', tab:activeTab}); } }

 function needLogin(){ const d=el('div','loginbox'); const b=el('button','loginbtn','登录 NUAA OJ'); b.addEventListener('click',()=>vscode.postMessage({type:'login'})); d.appendChild(el('div','muted','登录后可浏览题目、作业与提交记录')); d.appendChild(b); content.innerHTML=''; content.appendChild(d); }
 function error(t){ content.innerHTML=''; content.appendChild(el('div','err', t)); }

 // 首页
 function secTitle(t){ return el('div','sech',t); }
 function lineChart(stats){
   const dates=(stats&&stats.dateStrList)||[], ac=(stats&&stats.acCountList)||[], tot=(stats&&stats.totalCountList)||[];
   const n=dates.length; if(!n) return '<div class="muted">暂无数据</div>';
   const W=320,H=150,padL=30,padR=8,padT=10,padB=20,iw=W-padL-padR,ih=H-padT-padB;
   const max=Math.max.apply(null, tot.concat(ac).concat([1]));
   function X(i){ return padL + (n<=1? iw/2 : iw*i/(n-1)); }
   function Y(v){ return padT + ih*(1-(Number(v)||0)/max); }
   function poly(arr){ return arr.map(function(v,i){ return X(i).toFixed(1)+','+Y(v).toFixed(1); }).join(' '); }
   let s='<svg viewBox="0 0 '+W+' '+H+'" width="100%" height="'+H+'">';
   s+='<line x1="'+padL+'" y1="'+padT+'" x2="'+padL+'" y2="'+(padT+ih)+'" stroke="rgba(127,127,127,.35)"/>';
   s+='<line x1="'+padL+'" y1="'+(padT+ih)+'" x2="'+(padL+iw)+'" y2="'+(padT+ih)+'" stroke="rgba(127,127,127,.35)"/>';
   s+='<polyline fill="none" stroke="#909399" stroke-width="1.6" points="'+poly(tot)+'"/>';
   s+='<polyline fill="none" stroke="#0a84ff" stroke-width="2" points="'+poly(ac)+'"/>';
   tot.forEach(function(v,i){ s+='<circle cx="'+X(i).toFixed(1)+'" cy="'+Y(v).toFixed(1)+'" r="2.2" fill="#909399"><title>'+esc(dates[i])+' 总提交 '+v+'</title></circle>'; });
   ac.forEach(function(v,i){ s+='<circle cx="'+X(i).toFixed(1)+'" cy="'+Y(v).toFixed(1)+'" r="2.4" fill="#0a84ff"><title>'+esc(dates[i])+' AC '+v+'</title></circle>'; });
   dates.forEach(function(d,i){ if(n<=7 || i%2===0){ s+='<text x="'+X(i).toFixed(1)+'" y="'+(H-4)+'" font-size="9" fill="currentColor" text-anchor="middle">'+esc(d)+'</text>'; } });
   s+='</svg>';
   return s + '<div class="muted">■ AC <span style="color:#909399">■ 总提交</span> · 近7天（最大值 '+max+'）</div>';
 }
 function renderHome(data){
   content.innerHTML='';
   if(data.needLogin){ needLogin(); return; }
   // 过题榜单
   content.appendChild(secTitle('近 7 天过题榜单'));
   if(data.rankError){ content.appendChild(el('div','err','榜单加载失败：'+data.rankError)); }
   else if(data.rank && data.rank.length){
     const tbl=document.createElement('table'); const thead=document.createElement('thead'); const hr=document.createElement('tr');
     ['#','用户','昵称','AC'].forEach(function(h){ hr.appendChild(el('th','',h)); }); thead.appendChild(hr); tbl.appendChild(thead);
     const tb=document.createElement('tbody');
     data.rank.forEach(function(r,i){ const tr=document.createElement('tr');
       tr.appendChild(el('td','',String(i+1)));
       const tdu=el('td'); const a=el('a','runid',r.username||''); a.href='#'; a.title='打开个人主页'; a.addEventListener('click',function(e){ e.preventDefault(); vscode.postMessage({type:'openUser', uid:r.uid, username:r.username}); }); tdu.appendChild(a); if(r.titleName){ const tg=el('span','pill',r.titleName); tg.style.background=r.titleColor||'#409eff'; tg.style.marginLeft='4px'; tdu.appendChild(tg);} tr.appendChild(tdu);
       tr.appendChild(el('td','',r.nickname||''));
       tr.appendChild(el('td','',String(r.ac!=null?r.ac:'-')));
       tb.appendChild(tr);
     });
     tbl.appendChild(tb); appendTable(tbl);
   } else { content.appendChild(el('div','empty','暂无数据')); }
   // 提交统计
   content.appendChild(secTitle('近 7 天提交统计'));
   if(data.statsError){ content.appendChild(el('div','err','统计加载失败：'+data.statsError)); }
   else if(data.stats){ const d=el('div','hchart'); try{ d.innerHTML=lineChart(data.stats); }catch(e){ d.textContent='图表渲染失败：'+(e&&e.message); } content.appendChild(d);
     const st=data.stats, dates=st.dateStrList||[], acs=st.acCountList||[], tots=st.totalCountList||[];
     if(dates.length){
       const t=document.createElement('table'); const th=document.createElement('thead'); const hr=document.createElement('tr');
       ['日期','AC','总提交'].forEach(function(h){ hr.appendChild(el('th','',h)); }); th.appendChild(hr); t.appendChild(th);
       const tb=document.createElement('tbody'); let sumA=0,sumT=0;
       dates.forEach(function(dt,i){ const a=Number(acs[i])||0, tt=Number(tots[i])||0; sumA+=a; sumT+=tt; const tr=document.createElement('tr'); tr.appendChild(el('td','',dt)); tr.appendChild(el('td','',String(a))); tr.appendChild(el('td','',String(tt))); tb.appendChild(tr); });
       const tr=document.createElement('tr'); const tda=el('td','','合计'); tda.style.fontWeight='700'; tr.appendChild(tda); const a2=el('td','',String(sumA)); a2.style.fontWeight='700'; tr.appendChild(a2); const t2=el('td','',String(sumT)); t2.style.fontWeight='700'; tr.appendChild(t2); tb.appendChild(tr);
       t.appendChild(tb); content.appendChild(t);
     }
   }
   else content.appendChild(el('div','empty','暂无数据'));
   // 最近更新题目
   content.appendChild(secTitle('最近更新题目'));
   if(data.recentError){ content.appendChild(el('div','err','加载失败：'+data.recentError)); }
   else if(data.recent && data.recent.length){
     const list=el('div');
     data.recent.forEach(function(p){ const it=el('div','item'); it.appendChild(el('span','id',p.problemId)); it.appendChild(el('span','t',p.title||'')); it.title=p.title||''; it.addEventListener('click',function(){ vscode.postMessage({type:'openProblem', value:p.problemId}); }); list.appendChild(it); });
     content.appendChild(list);
   } else content.appendChild(el('div','empty','暂无数据'));
 }
 // 自由练习
 function renderProblems(data, keyword){
   content.innerHTML='';
   problemKeyword = keyword || '';
   const inp=el('input','search'); inp.placeholder='搜索题号 / 标题（回车）'; inp.value=keyword||'';
   inp.addEventListener('keydown',(e)=>{ if(e.key==='Enter'){ problemKeyword=inp.value; inp.disabled=true; inp.placeholder='搜索中…'; vscode.postMessage({type:'search', keyword:inp.value}); } });
   content.appendChild(inp);
   if(data.needLogin){ needLogin(); return; }
   if(data.error){ error(data.error); return; }
   const list=el('div');
   (data.items||[]).forEach((p)=>{ const it=el('div','item'); it.appendChild(el('span','id',p.id)); it.appendChild(el('span','diff d'+(p.difficulty||0), p.dlabel||'')); it.appendChild(el('span','t',p.title)); if(p.ac){ it.appendChild(el('span','ok','✓')); } else if(p.attempted){ const pg=el('span','pill',p.statusShort||'尝试'); pg.style.background=p.statusColor||'#f56c6c'; it.appendChild(pg); } it.title=p.tip||p.title; it.addEventListener('click',()=>vscode.postMessage({type:'openProblem', value:p.id})); list.appendChild(it); });
   content.appendChild(list);
   if(!(data.items||[]).length) content.appendChild(el('div','empty','没有找到题目。'));
 }
 // 课内实验
 window.__trainingBoxes = {};
 function fillTraining(tid, items, err){
   const box = window.__trainingBoxes && window.__trainingBoxes[tid];
   if(!box) return;
   box.innerHTML='';
   if(err){ box.appendChild(el('div','err',err)); return; }
   (items||[]).forEach((p)=>{ const it=el('div','item'); it.appendChild(el('span','id',p.id)); it.appendChild(el('span','diff d'+(p.difficulty||0), p.dlabel||'')); it.appendChild(el('span','t',p.title)); if(p.ac){ it.appendChild(el('span','ok','✓')); } else if(p.attempted){ const pg=el('span','pill',p.statusShort||'尝试'); pg.style.background=p.statusColor||'#f56c6c'; it.appendChild(pg); } it.title=p.tip||p.title; it.addEventListener('click',()=>vscode.postMessage({type:'openProblem', value:p.value})); box.appendChild(it); });
   if(!(items||[]).length) box.appendChild(el('div','empty','该题单暂无题目。'));
 }
 function renderTrainings(data){
   content.innerHTML='';
   if(data.needLogin){ needLogin(); return; }
   if(data.error){ error(data.error); return; }
   const all = data.items||[];
   const inp=el('input','search'); inp.placeholder='搜索课内实验（题单名）'; content.appendChild(inp);
   const box=el('div'); content.appendChild(box);
   function paint(kw){
     box.innerHTML=''; window.__trainingBoxes={};
     const list = all.filter((t)=> !kw || String(t.title||'').indexOf(kw)>=0 || String(t.category||'').indexOf(kw)>=0);
     list.forEach((t)=>{ const wrap=el('div'); const head=el('div','folder'); head.appendChild(el('span',null,'📁')); head.appendChild(el('span',null,t.title)); head.appendChild(el('span','badge',(t.count!=null? t.count+' 题':'')+(t.category?' · '+t.category:'')));
       const kids=el('div','children'); kids.style.display='none'; window.__trainingBoxes[t.tid]=kids;
       head.addEventListener('click',()=>{ if(kids.style.display==='none'){ kids.style.display='block'; if(!kids.dataset.loaded){ kids.dataset.loaded='1'; kids.appendChild(el('div','muted','加载中…')); vscode.postMessage({type:'expandTraining', tid:t.tid}); } } else kids.style.display='none'; });
       wrap.appendChild(head); wrap.appendChild(kids); box.appendChild(wrap); });
     if(!list.length) box.appendChild(el('div','empty','没有匹配的课内实验。'));
   }
   inp.addEventListener('input',()=>paint(inp.value.trim()));
   paint('');
   if(reopenTrainingTids.length){
     const tids = reopenTrainingTids.slice(); reopenTrainingTids = [];
     tids.forEach(function(tid){
       const kids = window.__trainingBoxes[tid];
       if(kids){ kids.style.display='block'; kids.dataset.loaded='1'; kids.innerHTML='<div class="muted">加载中…</div>'; vscode.postMessage({type:'expandTraining', tid:Number(tid)}); }
     });
   }
 }
 // 作业
 function renderHomework(data){
   content.innerHTML='';
   if(data.needLogin){ needLogin(); return; }
   if(data.error){ error(data.error); return; }
   if(data.course) content.appendChild(el('div','muted','课程：'+data.course));
   (data.chapters||[]).forEach((c)=>{
     const det=el('details'); det.setAttribute('data-chapter', c.label); if(openHomeworkChapters.has(c.label)) det.open=true; det.addEventListener('toggle', function(){ if(det.open) openHomeworkChapters.add(c.label); else openHomeworkChapters.delete(c.label); });
     const sum=el('summary','folder'); sum.appendChild(el('span',null,c.label+(c.current?'（当前）':''))); sum.appendChild(el('span','badge','作业 '+c.pass+'/'+c.total+((Number(c.practiceTotal)||0)>0 ? ' · 练习 '+c.practicePass+'/'+c.practiceTotal : ''))); det.appendChild(sum);
     const box=el('div','children');
     (c.homework||[]).forEach((p)=>box.appendChild(probItem(p,'作业')));
     if((c.practice||[]).length){ box.appendChild(el('div','muted','练习')); (c.practice||[]).forEach((p)=>box.appendChild(probItem(p,'练'))); }
     det.appendChild(box); content.appendChild(det);
   });
   if(!(data.chapters||[]).length) content.appendChild(el('div','empty','当前课程暂无作业。'));
 }
 // 测验
  let contestStatusFilter='all';
  let contestTypeFilter='all';
  let contestTab='intro';
  let lastContestData=null;
  let contestCountdownTimer=null;
  let announcementDetail=null;
  function contestStatusText(s){ return Number(s)<0 ? '未开始' : Number(s)===0 ? '进行中' : '已结束'; }
  function contestTypeText(t){ const n=Number(t); return n===0 ? 'ACM' : n===1 ? 'OI' : n===2 ? 'CTF' : ('赛制'+n); }
  function contestAuthText(a){ const n=Number(a); return n===0 ? '公开赛' : n===1 ? '私有赛' : n===2 ? '保护赛' : '需要密码'; }
  function contestLocal(v){ if(v==null||v==='') return ''; var ms=typeof v==='number'?v:Date.parse(String(v).replace(' ','T')); if(!Number.isFinite(ms)) return String(v); var d=new Date(ms); function p(n){return (n<10?'0':'')+n;} return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes()); }
  function contestTime(c){ const a=contestLocal(c.startTime); const b=contestLocal(c.endTime); return a||b ? (a+' ~ '+b) : '时间待定'; }
  function contestFilterChip(label, active, onClick){ const b=el('button','filter-chip'+(active?' active':''),label); b.type='button'; b.addEventListener('click',onClick); return b; }
  function renderContests(data){
    content.innerHTML='';
    if(data.needLogin){ needLogin(); return; }
    if(data.error){ error(data.error); return; }
    const all=data.items||[];
    const filterBox=el('div','contest-filters');
    const statusRow=el('div','filter-row'); statusRow.appendChild(el('span','filter-label','状态'));
    [['all','全部'],['0','进行中'],['-1','未开始'],['1','已结束']].forEach(function(o){ statusRow.appendChild(contestFilterChip(o[1], contestStatusFilter===o[0], function(){ contestStatusFilter=o[0]; renderContests(data); })); });
    filterBox.appendChild(statusRow);
    const typeRow=el('div','filter-row'); typeRow.appendChild(el('span','filter-label','赛制'));
    [['all','全部'],['0','ACM'],['1','OI'],['2','CTF']].forEach(function(o){ typeRow.appendChild(contestFilterChip(o[1], contestTypeFilter===o[0], function(){ contestTypeFilter=o[0]; renderContests(data); })); });
    filterBox.appendChild(typeRow);
    const filtered=all.filter(function(c){
      return (contestStatusFilter==='all' || String(c.status)===contestStatusFilter)
        && (contestTypeFilter==='all' || String(c.type)===contestTypeFilter);
    });
    filterBox.appendChild(el('div','filter-count','共 '+filtered.length+' / '+all.length+' 场'));
    content.appendChild(filterBox);
    filtered.forEach(function(c){
      const card=el('div','contest-card');
      const row=el('div','crow'); row.appendChild(el('span','ctitle',c.title||('测验 '+c.id)));
      row.appendChild(el('span','badge',contestStatusText(c.status)));
      row.appendChild(el('span','badge',contestTypeText(c.type)));
      row.appendChild(el('span','badge',contestAuthText(c.auth)));
      card.appendChild(row);
      card.appendChild(el('div','cmeta',contestTime(c)+((c.count!=null)?' · '+c.count+' 人参与':'')));
      if(c.description) card.appendChild(el('div','cmeta',c.description));
      const btn=el('button','cbtn','进入测验');
      btn.addEventListener('click',function(){ btn.disabled=true; content.innerHTML='<div class="empty">加载中…</div>'; vscode.postMessage({type:'openContest', cid:c.id}); });
      card.appendChild(btn);
      content.appendChild(card);
    });
    if(!all.length) content.appendChild(el('div','empty','暂无测验。'));
    else if(!filtered.length) content.appendChild(el('div','empty','没有符合筛选条件的测验。'));
  }
  function contestMs(v){
    if(v==null || v==='') return NaN;
    if(typeof v==='number') return v < 100000000000 ? v*1000 : v;
    var n=Number(v);
    if(Number.isFinite(n) && String(v).trim()!=='') return n < 100000000000 ? n*1000 : n;
    return Date.parse(String(v).replace(' ','T'));
  }
  function contestRemain(ms){
    if(!Number.isFinite(ms)) return '--:--:--';
    if(ms<=0) return '已结束';
    var s=Math.floor(ms/1000), h=Math.floor(s/3600), m=Math.floor((s%3600)/60), sec=s%60;
    function p(n){ return (n<10?'0':'')+n; }
    return p(h)+':'+p(m)+':'+p(sec);
  }
  function contestDuration(sec){
    if(sec==null || sec==='' || !Number.isFinite(Number(sec))) return '-';
    var s=Math.floor(Number(sec)); var h=Math.floor(s/3600), m=Math.floor((s%3600)/60);
    return h>0 ? (h+'h '+m+'m') : (m>0 ? (m+'m') : (s+'s'));
  }
  function contestTimeMs(ms){
    if(ms==null || ms==='' || !Number.isFinite(Number(ms))) return '-';
    var n=Number(ms);
    if(n<1000) return Math.floor(n)+'ms';
    var s=n/1000;
    if(s<60) return (s<10 ? s.toFixed(1) : Math.floor(s))+'s';
    return contestDuration(Math.floor(s));
  }
  function contestPageBar(payload,onPage){
    var total=Number(payload&&payload.total)||0, size=Number(payload&&payload.size)||30;
    var pages=Math.max(1,Number(payload&&payload.pages)||Math.ceil(total/size)||1);
    var page=Math.min(Math.max(1,Number(payload&&payload.page)||1),pages);
    var bar=el('div','pager');
    var prev=el('button','pg','‹'); prev.disabled=page<=1; if(!prev.disabled) prev.addEventListener('click',function(){onPage(page-1);});
    var next=el('button','pg','›'); next.disabled=page>=pages; if(!next.disabled) next.addEventListener('click',function(){onPage(page+1);});
    bar.appendChild(prev); bar.appendChild(el('span','pgdots','第 '+page+' / '+pages+' 页')); bar.appendChild(next);
    bar.appendChild(el('span','muted','共 '+total+' 条'));
    return bar;
  }
  function renderContestProblems(data){
    if(contestCountdownTimer){ clearInterval(contestCountdownTimer); contestCountdownTimer=null; }
    content.innerHTML='';
    var previousCid=lastContestData&&lastContestData.cid;
    lastContestData=data;
    if(String(data.cid)!==String(previousCid)){ contestTab='intro'; announcementDetail=null; }
    var back=el('button','cbtn','‹ 返回测验');
    back.addEventListener('click',function(){ contestTab='problems'; lastContestData=null; vscode.postMessage({type:'contestBack'}); });
    content.appendChild(back);
    if(data.error){ content.appendChild(el('div','err',data.error)); return; }
    var c=data.contest||{};
    var card=el('div','contest-card');
    var row=el('div','crow'); row.appendChild(el('span','ctitle',c.title||'测验详情'));
    row.appendChild(el('span','badge',contestStatusText(c.status)));
    row.appendChild(el('span','badge',contestTypeText(c.type)));
    row.appendChild(el('span','badge',contestAuthText(c.auth)));
    card.appendChild(row);
    card.appendChild(el('div','cmeta',contestTime(c)+((c.count!=null)?' · '+c.count+' 人参与':'')));
    var start=contestMs(c.startTime), end=contestMs(c.endTime), now=Date.now();
    if(Number.isFinite(start)&&Number.isFinite(end)&&end>start){
      var pct=Math.max(0,Math.min(100,(now-start)/(end-start)*100));
      var track=el('div','contest-progress'); var fill=el('div','contest-progress-fill'); fill.style.width=pct.toFixed(1)+'%'; track.appendChild(fill); card.appendChild(track);
      var remain=el('div','cmeta'); remain.appendChild(document.createTextNode('距结束 '));
      var val=el('strong','contest-countdown',contestRemain(end-now)); remain.appendChild(val); card.appendChild(remain);
      contestCountdownTimer=setInterval(function(){ var left=end-Date.now(); val.textContent=contestRemain(left); if(left<=0&&contestCountdownTimer){ clearInterval(contestCountdownTimer); contestCountdownTimer=null; } },1000);
    }
    content.appendChild(card);
    var tabBar=el('div','filters');
    [['intro','简介'],['problems','题目'],['submissions','提交'],['rank','排名'],['announcements','公告']].forEach(function(pair){
      var b=el('button','tab'+(contestTab===pair[0]?' active':''),pair[1]);
      b.addEventListener('click',function(){ if(contestTab===pair[0])return; contestTab=pair[0]; if(pair[0]!=='announcements') announcementDetail=null; renderContestProblems(lastContestData); });
      tabBar.appendChild(b);
    });
    content.appendChild(tabBar);
    if(contestTab==='intro'){
      var intro=el('div','contest-intro');
      intro.textContent=String(c.description||'暂无测验简介。');
      content.appendChild(intro);
      return;
    }
    if(contestTab==='problems'){
      var list=el('div');
      (data.items||[]).forEach(function(p){
        var it=el('div','item'); it.appendChild(el('span','id',p.id)); it.appendChild(el('span','t',p.title));
        if(p.ac){ it.appendChild(el('span','ok','✓')); }
        else if(p.attempted){ var pg=el('span','pill',p.statusShort||'尝试'); pg.style.background=p.statusColor||'#f56c6c'; it.appendChild(pg); }
        it.title=p.title;
        it.addEventListener('click',function(){ vscode.postMessage({type:'openProblem', value:p.value}); });
        list.appendChild(it);
      });
      content.appendChild(list);
      if(!(data.items||[]).length) content.appendChild(el('div','empty','该测验暂无题目。'));
      return;
    }
    if(contestTab==='submissions'){
      var sd=data.submissions||{items:[]};
      var fbar=el('div','filters');
      var stSel=document.createElement('select');
      [['','全部状态'],['0','AC'],['-1','WA'],['1','TLE'],['2','MLE'],['3','RE'],['-2','CE'],['-3','PE'],['4','SE'],['8','PA']].forEach(function(p){ var o=document.createElement('option'); o.value=p[0]; o.textContent=p[1]; stSel.appendChild(o); });
      stSel.value=(data.submissionFilter&&data.submissionFilter.status)||'';
      var mine=document.createElement('input'); mine.type='checkbox'; mine.checked=!!(data.submissionFilter&&data.submissionFilter.onlyMine);
      var mineLab=el('label',''); mineLab.appendChild(mine); mineLab.appendChild(document.createTextNode('只看我的'));
      var sz=document.createElement('select'); [15,30,50,100].forEach(function(n){ var o=document.createElement('option'); o.value=String(n); o.textContent=n+'条/页'; sz.appendChild(o); }); sz.value=String((data.submissionFilter&&data.submissionFilter.size)||30);
      function fireSub(page){ vscode.postMessage({type:'contestSubmissions',cid:data.cid,page:page,size:Number(sz.value),onlyMine:mine.checked,status:stSel.value}); }
      stSel.addEventListener('change',function(){fireSub(1);}); mine.addEventListener('change',function(){fireSub(1);}); sz.addEventListener('change',function(){fireSub(1);});
      fbar.appendChild(stSel); fbar.appendChild(mineLab); fbar.appendChild(sz); content.appendChild(fbar);
      if(sd.error){ content.appendChild(el('div','err',sd.error)); return; }
      var subs=sd.items||[];
      if(!subs.length){ content.appendChild(el('div','empty','暂无提交记录。')); return; }
      var tbl=document.createElement('table'); var thead=document.createElement('thead'); var hr=document.createElement('tr');
      ['RUNID','用户','题目','状态','分数','时间','内存','长度','语言','判题源','提交时间'].forEach(function(h){ hr.appendChild(el('th','',h)); }); thead.appendChild(hr); tbl.appendChild(thead);
      var tb=document.createElement('tbody');
      subs.forEach(function(r){
        var tr=document.createElement('tr');
        var td0=el('td'); var ra=el('a','runid','#'+r.submitId); ra.href='#'; ra.title='查看提交详情'; ra.addEventListener('click',function(e){e.preventDefault();vscode.postMessage({type:'openSubmission',submitId:r.submitId});}); td0.appendChild(ra); tr.appendChild(td0);
        var tdu=el('td'); if(r.uid&&r.username){ var ua=el('a','runid',r.username); ua.href='#'; ua.addEventListener('click',function(e){e.preventDefault();vscode.postMessage({type:'openUser',uid:r.uid,username:r.username});}); tdu.appendChild(ua); } else tdu.textContent=r.username||''; tr.appendChild(tdu);
        var tdp=el('td'); var pl=el('a','plink',(r.displayPid||'')+' '+(r.title||'')); pl.href='#'; pl.title='打开题目'; pl.addEventListener('click',function(e){e.preventDefault();vscode.postMessage({type:'openProblem',value:'contest/'+data.cid+'/problem/'+r.displayPid});}); tdp.appendChild(pl); tr.appendChild(tdp);
        var tdst=el('td'); var pill=el('span','pill',r.statusShort||''); pill.style.background=r.statusColor||'#909399'; tdst.appendChild(pill); tdst.appendChild(document.createTextNode(' '+(r.statusName||''))); tr.appendChild(tdst);
        tr.appendChild(el('td','',r.score==null?'-':String(r.score)));
        tr.appendChild(el('td','',(r.time==null?'-':r.time)+' ms'));
        tr.appendChild(el('td','',(r.memory==null?'-':r.memory)+' KB'));
        tr.appendChild(el('td','',(r.length==null?'-':r.length)+' B'));
        tr.appendChild(el('td','',r.language||''));
        tr.appendChild(el('td','',r.judger||''));
        tr.appendChild(el('td','',r.submitTime?String(r.submitTime):''));
        tb.appendChild(tr);
      });
      tbl.appendChild(tb); appendTable(tbl);
      content.appendChild(contestPageBar(sd,function(p){fireSub(p);}));
      return;
    }
    if(contestTab==='announcements'){
      var ad=data.announcements||{items:[]};
      if(announcementDetail){
        var ab=el('button','cbtn','‹ 返回公告');
        ab.addEventListener('click',function(){ announcementDetail=null; renderContestProblems(lastContestData); });
        content.appendChild(ab);
        content.appendChild(secTitle(announcementDetail.title||'公告'));
        content.appendChild(el('div','cmeta',(announcementDetail.username||'')+' · '+(announcementDetail.gmtCreate||'')));
        var body=el('div','contest-announcement-content'); body.textContent=String(announcementDetail.content||''); content.appendChild(body);
        return;
      }
      if(ad.error){ content.appendChild(el('div','err',ad.error)); return; }
      var alist=ad.items||[];
      if(!alist.length){ content.appendChild(el('div','empty','暂无公告。')); return; }
      var alistBox=el('div');
      alist.forEach(function(a){
        var row=el('div','item'); row.appendChild(el('span','t',a.title||'公告'));
        row.appendChild(el('span','muted',(a.username||'')+(a.gmtCreate?(' · '+a.gmtCreate):'')));
        row.title='查看公告'; row.addEventListener('click',function(){ announcementDetail=a; renderContestProblems(lastContestData); });
        alistBox.appendChild(row);
      });
      content.appendChild(alistBox);
      content.appendChild(contestPageBar(ad,function(p){ vscode.postMessage({type:'contestAnnouncements',cid:data.cid,page:p,size:20}); }));
      return;
    }
    var rd=data.rank||{items:[]};
    var rbar=el('div','filters');
    var search=document.createElement('input'); search.className='search'; search.placeholder='搜索用户名/昵称/学校'; search.value=(data.rankFilter&&data.rankFilter.search)||''; search.style.flex='1'; search.style.width='auto'; search.style.marginBottom='0';
    var rsz=document.createElement('select'); [15,30,50,100].forEach(function(n){ var o=document.createElement('option'); o.value=String(n); o.textContent=n+'条/页'; rsz.appendChild(o); }); rsz.value=String((data.rankFilter&&data.rankFilter.size)||30);
    function fireRank(page){ vscode.postMessage({type:'contestRank',cid:data.cid,page:page,size:Number(rsz.value),search:search.value.trim()}); }
    search.addEventListener('keydown',function(e){if(e.key==='Enter')fireRank(1);});
    rsz.addEventListener('change',function(){fireRank(1);});
    rbar.appendChild(search); rbar.appendChild(rsz); content.appendChild(rbar);
    if(rd.error){ content.appendChild(el('div','err',rd.error)); return; }
    var ranks=rd.items||[];
    if(!ranks.length){ content.appendChild(el('div','empty','暂无排名数据。')); return; }
    var isOI=Number(c.type)===1;
    var oiCols=isOI?(data.items||[]).map(function(p){return String(p.id);}):[];
    var rtbl=document.createElement('table'); var rthead=document.createElement('thead'); var rhr=document.createElement('tr');
    var rankCols=isOI?['#','用户','昵称','总分'].concat(oiCols).concat(['总用时','学校']):['#','用户','昵称','AC/题数','总用时','学校'];
    rankCols.forEach(function(h){ rhr.appendChild(el('th','',h)); }); rthead.appendChild(rhr); rtbl.appendChild(rthead);
    var rtb=document.createElement('tbody');
    ranks.forEach(function(r){
      var tr=document.createElement('tr');
      tr.appendChild(el('td','',r.rank===-1?'*':String(r.rank)));
      var tdu=el('td'); var ua=el('a','runid',r.username||''); ua.href='#'; ua.addEventListener('click',function(e){e.preventDefault();vscode.postMessage({type:'openUser',uid:r.uid,username:r.username});}); tdu.appendChild(ua); tr.appendChild(tdu);
      tr.appendChild(el('td','',r.nickname||r.realname||''));
      if(isOI){
        tr.appendChild(el('td','',r.score==null?'-':String(r.score)));
        oiCols.forEach(function(pid){ var sc=r.submissionInfo&&r.submissionInfo[pid]; tr.appendChild(el('td','',sc==null?'-':String(sc))); });
      } else tr.appendChild(el('td','',(r.ac||0)+'/'+(r.total||0)));
      tr.appendChild(el('td','',isOI?contestTimeMs(r.totalTime):contestDuration(r.totalTime)));
      tr.appendChild(el('td','',r.school||''));
      rtb.appendChild(tr);
    });
    rtbl.appendChild(rtb); content.appendChild(rtbl);
    content.appendChild(contestPageBar(rd,function(p){fireRank(p);}));
  }
  function probItem(p){ const it=el('div','item'); it.appendChild(el('span','id',p.id)); if(p.dlabel) it.appendChild(el('span','diff d'+(p.difficulty||0), p.dlabel)); it.appendChild(el('span','t',p.title)); if(p.ac){ it.appendChild(el('span','ok','✓')); } else if(p.attempted){ const pg=el('span','pill',p.statusShort||'未通过'); pg.style.background=p.statusColor||'#f56c6c'; it.appendChild(pg); } it.title=p.tip||p.title; it.addEventListener('click',()=>vscode.postMessage({type:'openProblem', value:p.id})); return it; }
 // 我的
 function renderMy(user){
   content.innerHTML='';
   if(!state.loggedIn || !user){ needLogin(); return; }
   const card=el('div','card');
   const initial=(user.nickname||user.username||'?').slice(0,1).toUpperCase();
   card.appendChild(el('div','avatar-mini',initial));
   const info=el('div');
   info.appendChild(el('div','name', user.nickname||user.username));
   info.appendChild(el('div','row','账号：'+user.username));
   if(user.school) info.appendChild(el('div','row','学校：'+user.school));
   if(user.signature) info.appendChild(el('div','row',user.signature));
   if(user.roles&&user.roles.length) info.appendChild(el('div','row','角色：'+user.roles.join(', ')));
   card.appendChild(info); content.appendChild(card);
   const menu=el('div','menu');
   function row(icon, label, fn){ const r=el('div','mrow'); r.appendChild(el('span','micon',icon)); r.appendChild(el('span','mlabel',label)); r.appendChild(el('span','mchev','›')); r.addEventListener('click',fn); menu.appendChild(r); }
   row('👤', '我的主页', function(){ vscode.postMessage({type:'openMyHome'}); });
   row('📥', '我的提交', function(){ openMySubs(); });
   row('🧹', '清理已通过代码', function(){ vscode.postMessage({type:'cleanAccepted'}); });
   row('🧭', '学径', function(){ vscode.postMessage({type:'openLearning'}); });
   row('🔔', '系统通知', function(){ vscode.postMessage({type:'openMessages'}); });
   row('⚙️', '设置', function(){ vscode.postMessage({type:'openSettings'}); });
   row('🚪', '退出登录', function(){ vscode.postMessage({type:'logout'}); });
   content.appendChild(menu);
 }
 function openMySubs(){ activeTab='status'; if(typeof setActive==='function') setActive(); vscode.postMessage({type:'status', onlyMine:true, status:'', page:1, size:30}); }

 // 我的
 let rankChartType = 'bar';
 let statusMode = 'formal';
 let reopenTrainingTids = [];
 let openHomeworkChapters = new Set();
 let lastRankData = null, lastRankFilters = null;
 function rankLegend(kind){ return kind==='acm' ? '<div class="rlegend"><span style="color:#0a84ff">■ AC</span> <span style="color:#909399">■ Total</span></div>' : '<div class="rlegend"><span style="color:#8b5cf6">■ Score</span></div>'; }
 function barSpan(v,max,color){ const w=Math.max(2,Math.round(v/max*100)); return '<div class="rbarwrap"><div class="rbar" style="width:'+w+'%;background:'+color+'"></div><span class="rbarval">'+v+'</span></div>'; }
 function rankBarInner(top,kind){ const max=Math.max.apply(null, top.map(function(r){ return Math.max(r.ac||0,r.total||0,r.score||0); }).concat([1])); let h=''; top.forEach(function(r){ h+='<div class="rrow"><span class="rname">'+esc(r.username||r.nickname||'')+'</span><div class="rbars">'; if(kind==='acm'){ h+=barSpan(r.ac||0,max,'#0a84ff'); h+=barSpan(r.total||0,max,'#909399'); } else h+=barSpan(r.score||0,max,'#8b5cf6'); h+='</div></div>'; }); return h; }
 function rankLineSvg(top,kind){
   const n=top.length; if(!n) return '<div class="muted">暂无数据</div>';
   const W=320,H=140,padL=26,padR=8,padT=10,padB=14,iw=W-padL-padR,ih=H-padT-padB;
   const series = kind==='acm' ? [['AC',top.map(function(r){return r.ac||0;}),'#0a84ff'],['Total',top.map(function(r){return r.total||0;}),'#909399']] : [['Score',top.map(function(r){return r.score||0;}),'#8b5cf6']];
   let allv=[]; series.forEach(function(se){ allv=allv.concat(se[1]); });
   const max=Math.max.apply(null, allv.concat([1]));
   function X(i){ return padL+(n<=1?iw/2:iw*i/(n-1)); } function Y(v){ return padT+ih*(1-v/max); }
   let s='<svg viewBox="0 0 '+W+' '+H+'" width="100%" height="'+H+'">';
   s+='<line x1="'+padL+'" y1="'+padT+'" x2="'+padL+'" y2="'+(padT+ih)+'" stroke="rgba(127,127,127,.35)"/><line x1="'+padL+'" y1="'+(padT+ih)+'" x2="'+(padL+iw)+'" y2="'+(padT+ih)+'" stroke="rgba(127,127,127,.35)"/>';
   series.forEach(function(se){ const pts=se[1].map(function(v,i){return X(i).toFixed(1)+','+Y(v).toFixed(1);}).join(' '); s+='<polyline fill="none" stroke="'+se[2]+'" stroke-width="2" points="'+pts+'"/>'; se[1].forEach(function(v,i){ s+='<circle cx="'+X(i).toFixed(1)+'" cy="'+Y(v).toFixed(1)+'" r="2" fill="'+se[2]+'"/>'; }); });
   const slot=n<=1?iw:iw/(n-1);
   top.forEach(function(r,i){ const tip = kind==='acm' ? ('#'+(i+1)+' '+esc(r.username||'')+'  ·  AC '+(r.ac||0)+'  ·  Total '+(r.total||0)) : ('#'+(i+1)+' '+esc(r.username||'')+'  ·  Score '+(r.score||0)); const x=X(i); s+='<rect x="'+(x-slot/2).toFixed(1)+'" y="'+padT+'" width="'+slot.toFixed(1)+'" height="'+ih+'" fill="transparent" data-tip="'+tip+'"/>'; });
   top.forEach(function(r,i){ s+='<text x="'+X(i).toFixed(1)+'" y="'+(H-3)+'" font-size="8" fill="currentColor" text-anchor="middle">'+(i+1)+'</text>'; });
   s+='</svg>'; return s;
 }
 function rankStackSvg(top,kind){
   const n=top.length; if(!n) return '<div class="muted">暂无数据</div>';
   const W=320,H=140,padL=8,padR=8,padT=10,padB=14,iw=W-padL-padR,ih=H-padT-padB;
   const max=Math.max.apply(null, top.map(function(r){ return kind==='acm' ? (r.total||0) : (r.score||0); }).concat([1]));
   const slot=iw/n; const bw=Math.max(4,slot*0.6);
   let s='<svg viewBox="0 0 '+W+' '+H+'" width="100%" height="'+H+'">';
   s+='<line x1="'+padL+'" y1="'+(padT+ih)+'" x2="'+(padL+iw)+'" y2="'+(padT+ih)+'" stroke="rgba(127,127,127,.35)"/>';
   top.forEach(function(r,i){ const cx=padL+slot*(i+0.5); const x=(cx-bw/2).toFixed(1); const base=padT+ih;
     if(kind==='acm'){ const ac=r.ac||0, tot=r.total||0; const hAc=ih*ac/max, hRest=ih*Math.max(0,tot-ac)/max; const yRest=base-hAc-hRest;
       if(hRest>0) s+='<rect x="'+x+'" y="'+yRest.toFixed(1)+'" width="'+bw.toFixed(1)+'" height="'+hRest.toFixed(1)+'" fill="#909399"/>';
       s+='<rect x="'+x+'" y="'+(base-hAc).toFixed(1)+'" width="'+bw.toFixed(1)+'" height="'+hAc.toFixed(1)+'" fill="#0a84ff"/>';
     } else { const h=ih*(r.score||0)/max; s+='<rect x="'+x+'" y="'+(base-h).toFixed(1)+'" width="'+bw.toFixed(1)+'" height="'+h.toFixed(1)+'" fill="#8b5cf6"/>'; }
     s+='<text x="'+cx.toFixed(1)+'" y="'+(H-3)+'" font-size="8" fill="currentColor" text-anchor="middle">'+(i+1)+'</text>';
   });
   top.forEach(function(r,i){ const cx=padL+slot*(i+0.5); const tip = kind==='acm' ? ('#'+(i+1)+' '+esc(r.username||'')+'  ·  AC '+(r.ac||0)+'  ·  Total '+(r.total||0)) : ('#'+(i+1)+' '+esc(r.username||'')+'  ·  Score '+(r.score||0)); s+='<rect x="'+(padL+slot*i).toFixed(1)+'" y="'+padT+'" width="'+slot.toFixed(1)+'" height="'+ih+'" fill="transparent" data-tip="'+tip+'"/>'; });
   s+='</svg>'; return s;
 }
 function renderRank(data, filters){
   content.innerHTML='';
   if(data.needLogin){ needLogin(); return; }
   const f={ kind:(filters&&filters.kind)==='oi'?'oi':'acm', page:(data&&data.page)||1, size:(data&&data.size)||30, search:(filters&&filters.search)||'' };
   function fire(){ vscode.postMessage({type:'rank', kind:f.kind, page:f.page, size:f.size, search:f.search}); }
   const bar=el('div','filters');
   const bA=el('button','tab'+(f.kind==='acm'?' active':''),'ACM'); const bO=el('button','tab'+(f.kind==='oi'?' active':''),'OI');
   bA.addEventListener('click',function(){ f.kind='acm'; f.page=1; fire(); });
   bO.addEventListener('click',function(){ f.kind='oi'; f.page=1; fire(); });
   const inp=el('input','search'); inp.placeholder='搜索用户/昵称'; inp.value=f.search; inp.style.marginBottom='0'; inp.style.flex='1'; inp.style.width='auto'; inp.style.minWidth='0';
   inp.addEventListener('keydown',function(e){ if(e.key==='Enter'){ f.search=inp.value.trim(); f.page=1; fire(); } });
   const sizeSel=document.createElement('select'); [15,30,50,100].forEach(function(n){ var o=document.createElement('option'); o.value=String(n); o.textContent=n+'条/页'; sizeSel.appendChild(o); }); sizeSel.value=String(f.size);
   sizeSel.addEventListener('change',function(){ f.size=Number(sizeSel.value); f.page=1; fire(); });
   bar.appendChild(bA); bar.appendChild(bO); bar.appendChild(inp); bar.appendChild(sizeSel); content.appendChild(bar);
   if(data.error){ error(data.error); return; }
   const items=data.items||[];
   if(!items.length){ content.appendChild(el('div','empty','没有匹配的排名。')); return; }
   const top=items.slice(0,10);
   lastRankData=data; lastRankFilters={kind:f.kind,page:f.page,size:f.size,search:f.search};
   const cbar=el('div','filters');
   const types = f.kind==='acm' ? [['bar','柱状'],['line','折线'],['stack','堆叠']] : [['bar','柱状'],['line','折线']];
   types.forEach(function(pair){ const b=el('button','tab'+(rankChartType===pair[0]?' active':''),pair[1]); b.addEventListener('click',function(){ rankChartType=pair[0]; renderRank(lastRankData,lastRankFilters); }); cbar.appendChild(b); });
   content.appendChild(cbar);
   const chart=el('div','rchart');
   try{
     chart.innerHTML = (rankChartType==='line') ? (rankLineSvg(top,f.kind)+rankLegend(f.kind))
       : (rankChartType==='stack') ? (rankStackSvg(top,f.kind)+rankLegend(f.kind))
       : (rankBarInner(top,f.kind)+rankLegend(f.kind));
   }catch(e){ chart.textContent='图表渲染失败：'+(e&&e.message); }
   content.appendChild(chart);
   attachTips(chart);
   const tbl=document.createElement('table');
   const thead=document.createElement('thead'); const hr=document.createElement('tr');
   const cols = f.kind==='acm' ? ['#','用户','昵称','AC/Total','AC率','签名'] : ['#','用户','昵称','得分','AC/Total','AC率','签名'];
   cols.forEach(function(h){ hr.appendChild(el('th','',h)); }); thead.appendChild(hr); tbl.appendChild(thead);
   const tb=document.createElement('tbody');
   items.forEach(function(r){
     const tr=document.createElement('tr');
     tr.appendChild(el('td','',String(r.rank)));
     const tdu=el('td'); const ua=el('a','runid', r.username||''); ua.href='#'; ua.title='打开个人主页'; ua.addEventListener('click',function(e){ e.preventDefault(); vscode.postMessage({type:'openUser', uid:r.uid, username:r.username}); }); tdu.appendChild(ua); if(r.titleName){ const tg=el('span','pill',r.titleName); tg.style.background=r.titleColor||'#409eff'; tg.style.marginLeft='4px'; tdu.appendChild(tg); } tr.appendChild(tdu);
     tr.appendChild(el('td','',r.nickname||''));
     if(f.kind!=='acm') tr.appendChild(el('td','',String(r.score!=null?r.score:'-')));
     tr.appendChild(el('td','',(r.ac||0)+'/'+(r.total||0)));
     tr.appendChild(el('td','', r.total? ((r.ac||0)/r.total*100).toFixed(1)+'%':'0%'));
     tr.appendChild(el('td','',r.signature||''));
     tb.appendChild(tr);
   });
   tbl.appendChild(tb); appendTable(tbl);
   const total=Number(data.total)||0; const size=Number(data.size)||f.size; const pages=Math.max(1,Number(data.pages)||Math.ceil(total/size)||1); const cur=Math.min(Math.max(1,Number(data.page)||1),pages);
   function go(p){ f.page=p; fire(); }
   function mk(label,page,dis,act){ const b=el('button','pg'+(act?' active':''),label); if(dis)b.disabled=true; else b.addEventListener('click',function(){ go(page); }); return b; }
   function pageList(c,t){ const a=[]; if(t<=7){ for(var i=1;i<=t;i++)a.push(i); return a; } a.push(1); var s=Math.max(2,c-1),e=Math.min(t-1,c+1); if(s>2)a.push('...'); for(var j=s;j<=e;j++)a.push(j); if(e<t-1)a.push('...'); if(t>1)a.push(t); return a; }
   const pager=el('div','pager');
   pager.appendChild(mk('‹',Math.max(1,cur-1),cur<=1,false));
   pageList(cur,pages).forEach(function(pg){ if(pg==='...')pager.appendChild(el('span','pgdots','…')); else pager.appendChild(mk(String(pg),Number(pg),false,Number(pg)===cur)); });
   pager.appendChild(mk('›',Math.min(pages,cur+1),cur>=pages,false));
   content.appendChild(pager);
   content.appendChild(el('div','muted','共 '+total+' 人 · 第 '+cur+' / '+pages+' 页'));
 }
 function statusSubTabs(){
   const bar=el('div','filters');
   const bf=el('button','tab'+(statusMode==='formal'?' active':''),'正式提交');
   const bs=el('button','tab'+(statusMode==='self'?' active':''),'在线自测');
   bf.addEventListener('click',function(){ if(statusMode==='formal') return; statusMode='formal'; content.innerHTML='<div class="empty">加载中…</div>'; vscode.postMessage({type:'status',onlyMine:false,status:'',page:1,size:30}); });
   bs.addEventListener('click',function(){ if(statusMode==='self') return; statusMode='self'; content.innerHTML='<div class="empty">加载中…</div>'; vscode.postMessage({type:'selfTests',onlyMine:false,status:'',page:1,size:20}); });
   bar.appendChild(bf); bar.appendChild(bs); return bar;
 }
 function stColor(s){ if(Number(s)===0) return '#67c23a'; if(Number(s)===-1) return '#f56c6c'; if(Number(s)===-2) return '#e6a23c'; if(Number(s)===1) return '#409eff'; if(Number(s)===3) return '#f56c6c'; return '#909399'; }
 function renderSelfTests(data, filters){
   content.innerHTML=''; content.appendChild(statusSubTabs());
   if(statusMode!=='self') return;
   if(data.needLogin){ needLogin(); return; }
   const f={ onlyMine:!!(filters&&filters.onlyMine), status:(filters&&filters.status!=null)?String(filters.status):'', page:(data&&data.page)||1, size:(data&&data.size)||20 };
   function fire(){ vscode.postMessage({type:'selfTests', onlyMine:f.onlyMine, status:f.status, page:f.page, size:f.size}); }
   const bar=el('div','filters');
   const sel=document.createElement('select');
   [['','全部状态'],['0','输出符合预期'],['-1','输出不符'],['-2','编译错误'],['1','超时'],['2','内存超限'],['3','运行错误']].forEach(function(p){ const o=document.createElement('option'); o.value=p[0]; o.textContent=p[1]; sel.appendChild(o); });
   sel.value=f.status; sel.addEventListener('change',function(){ f.status=sel.value; f.page=1; fire(); });
   const chk=document.createElement('input'); chk.type='checkbox'; chk.checked=f.onlyMine; chk.addEventListener('change',function(){ f.onlyMine=chk.checked; f.page=1; fire(); });
   const lab=el('label',''); lab.appendChild(chk); lab.appendChild(document.createTextNode('只看我的'));
   const sizeSel=document.createElement('select'); [15,30,50,100].forEach(function(n){ const o=document.createElement('option'); o.value=String(n); o.textContent=n+'条/页'; sizeSel.appendChild(o); }); sizeSel.value=String(f.size); sizeSel.addEventListener('change',function(){ f.size=Number(sizeSel.value); f.page=1; fire(); });
   bar.appendChild(sel); bar.appendChild(lab); bar.appendChild(sizeSel); content.appendChild(bar);
   if(data.error){ error(data.error); return; }
   const items=data.items||[];
   if(!items.length){ content.appendChild(el('div','empty','没有匹配的在线自测记录。')); return; }
   const tbl=document.createElement('table'); const thead=document.createElement('thead'); const hr=document.createElement('tr');
   ['RUNID','用户','题目','状态','时间','内存','语言','提交时间'].forEach(function(h){ hr.appendChild(el('th','',h)); }); thead.appendChild(hr); tbl.appendChild(thead);
   const tb=document.createElement('tbody');
   items.forEach(function(r){ const tr=document.createElement('tr');
     tr.appendChild(el('td','','#'+r.submitId));
     const tdu=el('td'); if(r.uid && r.username){ const ua=el('a','runid',r.username); ua.href='#'; ua.title='打开个人主页'; ua.addEventListener('click',function(e){ e.preventDefault(); vscode.postMessage({type:'openUser', uid:r.uid, username:r.username}); }); tdu.appendChild(ua); } else tdu.textContent=r.username||''; tr.appendChild(tdu);
     const tdp=el('td'); const pl=el('a','plink',(r.displayPid||'')+' '+(r.title||'')); pl.href='#'; pl.title='打开题目'; pl.addEventListener('click',function(e){ e.preventDefault(); vscode.postMessage({type:'openProblem', value:r.displayPid}); }); tdp.appendChild(pl); tr.appendChild(tdp);
     const tds=el('td'); const pill=el('span','pill',r.statusLabel||('状态'+r.status)); pill.style.background=stColor(r.status); tds.appendChild(pill); tr.appendChild(tds);
     tr.appendChild(el('td','',(r.time==null?'-':r.time)+' ms'));
     tr.appendChild(el('td','',(r.memory==null?'-':r.memory)+' KB'));
     tr.appendChild(el('td','',r.language||''));
     tr.appendChild(el('td','',r.submitTime||''));
     tb.appendChild(tr);
   });
   tbl.appendChild(tb); appendTable(tbl);
   const total=Number(data.total)||0; const size=Number(data.size)||f.size; const pages=Math.max(1,Number(data.pages)||Math.ceil(total/size)||1); const cur=Math.min(Math.max(1,Number(data.page)||1),pages);
   function go(p){ f.page=p; fire(); }
   function mk(l,page,dis,act){ const b=el('button','pg'+(act?' active':''),l); if(dis)b.disabled=true; else b.addEventListener('click',function(){go(page);}); return b; }
   function pageList(c,t){ const a=[]; if(t<=7){ for(var i=1;i<=t;i++)a.push(i); return a; } a.push(1); var s=Math.max(2,c-1),e=Math.min(t-1,c+1); if(s>2)a.push('...'); for(var j=s;j<=e;j++)a.push(j); if(e<t-1)a.push('...'); if(t>1)a.push(t); return a; }
   const pager=el('div','pager');
   pager.appendChild(mk('‹',Math.max(1,cur-1),cur<=1,false));
   pageList(cur,pages).forEach(function(pg){ if(pg==='...')pager.appendChild(el('span','pgdots','…')); else pager.appendChild(mk(String(pg),Number(pg),false,Number(pg)===cur)); });
   pager.appendChild(mk('›',Math.min(pages,cur+1),cur>=pages,false));
   content.appendChild(pager);
   content.appendChild(el('div','muted','共 '+total+' 条 · 第 '+cur+' / '+pages+' 页'));
 }
 function renderStatus(data, filters){
   content.innerHTML=''; content.appendChild(statusSubTabs());
   if(statusMode!=='formal') return;
   if(data.needLogin){ needLogin(); return; }
   const f={ onlyMine:!!(filters&&filters.onlyMine), status:(filters&&filters.status!=null)?String(filters.status):'', page:(data&&data.page)||1, size:(data&&data.size)||15 };
   function fire(){ vscode.postMessage({type:'status', onlyMine:f.onlyMine, status:f.status, page:f.page, size:f.size}); }
   const bar=el('div','filters');
   const sel=document.createElement('select');
   const opts=[['','全部状态'],['0','AC'],['-1','WA'],['1','TLE'],['2','MLE'],['3','RE'],['-2','CE'],['-3','PE'],['4','SE'],['8','PA']];
   opts.forEach(function(pair){ const o=document.createElement('option'); o.value=pair[0]; o.textContent=pair[1]; sel.appendChild(o); });
   sel.value=f.status;
   const chk=document.createElement('input'); chk.type='checkbox'; chk.checked=f.onlyMine;
   const lab=el('label',''); lab.appendChild(chk); lab.appendChild(document.createTextNode('只看我的'));
   const sizeSel=document.createElement('select');
   [15,30,50,100].forEach(function(n){ const o=document.createElement('option'); o.value=String(n); o.textContent=n+'条/页'; sizeSel.appendChild(o); });
   sizeSel.value=String(f.size);
   sel.addEventListener('change',function(){ f.status=sel.value; f.page=1; fire(); });
   chk.addEventListener('change',function(){ f.onlyMine=chk.checked; f.page=1; fire(); });
   sizeSel.addEventListener('change',function(){ f.size=Number(sizeSel.value); f.page=1; fire(); });
   bar.appendChild(sel); bar.appendChild(lab); bar.appendChild(sizeSel); content.appendChild(bar);
   if(data.error){ error(data.error); return; }
   const items=data.items||[];
   if(!items.length){ content.appendChild(el('div','empty','没有匹配的提交。')); return; }
   const tbl=document.createElement('table');
   const thead=document.createElement('thead'); const hr=document.createElement('tr');
   ['RUNID','用户','题目','状态','时间','内存','语言','提交时间'].forEach(function(h){ hr.appendChild(el('th','',h)); }); thead.appendChild(hr); tbl.appendChild(thead);
   const tb=document.createElement('tbody');
   items.forEach(function(r){
     const tr=document.createElement('tr');
     const td0=el('td'); const a=el('a','runid','#'+r.submitId); a.href='#'; a.title='在 VS Code 中查看提交详情'; a.addEventListener('click',function(e){ e.preventDefault(); vscode.postMessage({type:'openSubmission', submitId:r.submitId}); }); td0.appendChild(a); tr.appendChild(td0);
     const tdu=el('td'); if(r.uid && r.username){ const ua=el('a','runid',r.username); ua.href='#'; ua.title='打开个人主页'; ua.addEventListener('click',function(e){ e.preventDefault(); vscode.postMessage({type:'openUser', uid:r.uid, username:r.username}); }); tdu.appendChild(ua); } else tdu.textContent=r.username||''; tr.appendChild(tdu);
     const tdp=el('td'); const pl=el('a','plink',(r.displayPid||'')+' '+(r.title||'')); pl.href='#'; pl.title='打开题目'; pl.addEventListener('click',function(e){ e.preventDefault(); vscode.postMessage({type:'openProblem', value:r.displayPid}); }); tdp.appendChild(pl); tr.appendChild(tdp);
     const tdst=el('td'); const pill=el('span','pill',r.statusShort); pill.style.background=r.statusColor; tdst.appendChild(pill); tdst.appendChild(document.createTextNode(' '+r.statusName)); tr.appendChild(tdst);
     tr.appendChild(el('td','',(r.time==null?'-':r.time)+' ms'));
     tr.appendChild(el('td','',(r.memory==null?'-':r.memory)+' KB'));
     tr.appendChild(el('td','',r.language||''));
     tr.appendChild(el('td','',r.submitTime? new Date(r.submitTime).toLocaleString():''));
     tb.appendChild(tr);
   });
   tbl.appendChild(tb); appendTable(tbl);

   const total=Number(data.total)||0;
   const size=Number(data.size)||f.size;
   const pages=Math.max(1, Number(data.pages)||Math.ceil(total/size)||1);
   const cur=Math.min(Math.max(1, Number(data.page)||1), pages);
   function go(p){ f.page=p; fire(); }
   function mk(label,page,disabled,active){ const b=el('button','pg'+(active?' active':''),label); if(disabled){ b.disabled=true; } else { b.addEventListener('click',function(){ go(page); }); } return b; }
   function pageList(c,t){ const arr=[]; if(t<=7){ for(var i=1;i<=t;i++) arr.push(i); return arr; } arr.push(1); const s=Math.max(2,c-1), e=Math.min(t-1,c+1); if(s>2) arr.push('...'); for(var i2=s;i2<=e;i2++) arr.push(i2); if(e<t-1) arr.push('...'); if(t>1) arr.push(t); return arr; }
   const pager=el('div','pager');
   pager.appendChild(mk('‹', Math.max(1,cur-1), cur<=1, false));
   pageList(cur,pages).forEach(function(pg){ if(pg==='...'){ pager.appendChild(el('span','pgdots','…')); } else { pager.appendChild(mk(String(pg), Number(pg), false, Number(pg)===cur)); } });
   pager.appendChild(mk('›', Math.min(pages,cur+1), cur>=pages, false));
   content.appendChild(pager);
   content.appendChild(el('div','muted','共 '+total+' 条 · 第 '+cur+' / '+pages+' 页'));
 }

 window.addEventListener('message',(e)=>{ const m=e.data;
   if(m.type==='tabs'){ applyTabs(m.tabs); return; }
   if(m.type==='refreshStart'){ refreshStart(); return; }
   if(m.type==='refreshDone'){ finishRefresh(); return; }
    if(m.type==='homeworkBadge'){ setHomeworkBadge(m.state||''); return; }
   if(m.type==='status'){ if(activeTab!=='status' || statusMode!=='formal') return; renderStatus(m.payload, m.filters); return; }
   if(m.type==='selfTests'){ if(activeTab!=='status' || statusMode!=='self') return; renderSelfTests(m.payload, m.filters); return; }
   if(m.type==='rank'){ if(activeTab!=='rank') return; renderRank(m.payload, m.filters); return; }
   if(m.type==='home'){ if(activeTab!=='home') return; renderHome(m.payload); return; }
   if(m.type==='state'){ state.loggedIn=m.loggedIn; state.user=m.user; if(activeTab==='my'){ vscode.postMessage({type:'tab',tab:'my'}); } }
   else if(m.type==='data'){ if(m.tab!==activeTab) return; const tab=m.tab; if(tab==='problems') renderProblems(m.payload,m.keyword); else if(tab==='trainings') renderTrainings(m.payload); else if(tab==='contests'){ contestStatusFilter='all'; contestTypeFilter='all'; renderContests(m.payload); } else if(tab==='homework') renderHomework(m.payload); else if(tab==='my') renderMy(m.payload); }
    else if(m.type==='contestProblems'){ if(activeTab!=='contests') return; renderContestProblems(m); }
    else if(m.type==='contestSubmissions'){ if(activeTab!=='contests'||!lastContestData) return; lastContestData.cid=m.cid; lastContestData.submissions=m.payload; lastContestData.submissionFilter=m.filters; contestTab='submissions'; renderContestProblems(lastContestData); }
    else if(m.type==='contestRank'){ if(activeTab!=='contests'||!lastContestData) return; lastContestData.cid=m.cid; lastContestData.rank=m.payload; lastContestData.rankFilter=m.filters; contestTab='rank'; renderContestProblems(lastContestData); }
    else if(m.type==='contestAnnouncements'){ if(activeTab!=='contests'||!lastContestData) return; lastContestData.cid=m.cid; lastContestData.announcements=m.payload; contestTab='announcements'; announcementDetail=null; renderContestProblems(lastContestData); }
   else if(m.type==='trainingProblems'){ fillTraining(m.tid, m.items, m.error); }
   else if(m.type==='reload'){ if(activeTab==='trainings'){ reopenTrainingTids = Object.keys(window.__trainingBoxes||{}).filter(function(tid){ var k=window.__trainingBoxes[tid]; return k && k.style.display!=='none'; }).map(Number); } vscode.postMessage({type:'tab',tab:activeTab,keyword:problemKeyword}); }
   else if(m.type==='focusSearch'){ const i=document.querySelector('input.search'); if(i) i.focus(); }
   else if(m.type==='error'){ error(m.text); }
 });
 vscode.postMessage({type:'ready'});
 vscode.postMessage({type:'tab',tab:'home'});
</script></body></html>`;
  }
}




