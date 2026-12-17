import { invoke } from "@tauri-apps/api/core";

type Num = number | null | undefined;
type Pokemon = { nome?: string; nivel?: Num; hp?: Num; maxHp?: Num; ativo?: boolean; shiny?: boolean };
type Sessao = {
  abates?: Num;
  capturas?: Num;
  shinies?: Num;
  fugas?: Num;
  mortes?: Num;
  abatesHora?: Num;
  ouro?: Num;
  xp?: Num;
  capturasHora?: Num;
  ouroHora?: Num;
  xpHora?: Num;
};
type Estoque = { recompra: boolean; pausada: boolean; bolas: Num; pocoes: Num; revives: Num };
type Conta = {
  id: string;
  nome: string;
  off: boolean;
  conectada: boolean;
  login: boolean;
  rodandoDesde: Num;
  nick: string | null;
  nivel: Num;
  nivelPct: Num;
  ouro: Num;
  gemas: Num;
  local: { tipo?: string; nome?: string } | null;
  time: Pokemon[] | null;
  sessao: Sessao | null;
  estoque: Estoque | null;
  lives: string | null;
};
type State = { contas: Conta[] };

const LOCAIS: Record<string, string> = { hunt: "Hunt", centro: "No centro", safari: "Safari", torre: "Torre", boss: "Boss" };
const fmtInt = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const fmtCompacto = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
const fmtPct = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });

const list = document.getElementById("accounts")!;
const empty = document.getElementById("empty")!;

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function fmtNum(v: Num): string {
  if (!isNum(v)) return "—";
  return Math.abs(v) >= 100000 ? fmtCompacto.format(v) : fmtInt.format(v);
}

function duration(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60000);
  if (min < 1) return "menos de 1 min";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

function el(tag: string, cls?: string | null, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function cell(label: string, value: string, cls?: string | null): HTMLElement {
  const d = el("div");
  d.append(el("span", null, label), el("b", cls, value));
  return d;
}

function bar(pct: number, cls?: string): HTMLElement {
  const b = el("div", "cv-bar");
  const i = el("i", cls);
  i.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  b.append(i);
  return b;
}

function block(title: string, extra?: HTMLElement, cls?: string): HTMLElement {
  const b = el("div", `cv-block${cls ? ` ${cls}` : ""}`);
  const h = el("h3", null, title);
  if (extra) h.append(extra);
  b.append(h);
  return b;
}

function status(c: Conta): { dot: string; label: string; problem: boolean } {
  if (c.off) return { dot: "off", label: "Desligada", problem: true };
  if (c.login) return { dot: "warn", label: "Na tela de login", problem: true };
  if (!c.conectada) return { dot: "danger", label: "Desconectada", problem: true };
  return { dot: "ok", label: "Jogando", problem: false };
}

function place(l: Conta["local"]): string | null {
  if (!l) return null;
  const kind = l.tipo ? LOCAIS[l.tipo] : undefined;
  if (kind && l.nome) return `${kind} · ${l.nome}`;
  return kind || l.nome || null;
}

function teamItem(p: Pokemon): HTMLElement {
  const li = el("li", `cv-poke${p.ativo ? " ativo" : ""}`);
  const name = el("div", "cv-poke-nome");
  if (p.shiny) name.append(el("span", "sh", "✦"));
  name.append(p.nome || "?");
  if (p.ativo) name.append(el("span", "campo", "em campo"));
  li.append(name, el("div", "cv-poke-nv", isNum(p.nivel) ? `nv ${fmtInt.format(p.nivel)}` : ""));
  if (isNum(p.hp) && isNum(p.maxHp) && p.maxHp > 0) {
    const pct = (p.hp / p.maxHp) * 100;
    li.append(bar(pct, pct < 20 ? "baixo" : pct < 50 ? "meio" : ""), el("div", "cv-poke-hp", `${fmtNum(p.hp)}/${fmtNum(p.maxHp)}`));
  }
  return li;
}

function stockBlock(e: Estoque): HTMLElement {
  const note = !e.recompra
    ? el("small", "cv-st", "recompra desligada")
    : e.pausada
      ? el("small", "cv-st warn", "recompra pausada")
      : el("small", "cv-st ok", "recompra ligada");
  const b = block("Estoque", note, "cv-stock");
  const g = el("div", "cv-grid");
  g.append(cell("Bolas", fmtNum(e.bolas)), cell("Poções", fmtNum(e.pocoes)), cell("Revives", fmtNum(e.revives)));
  b.append(g);
  return b;
}

function details(c: Conta): HTMLElement {
  const d = el("div", "cv-details");

  // O estoque vem primeiro: é o que esta visão existe para mostrar.
  if (c.estoque) d.append(stockBlock(c.estoque));

  if (Array.isArray(c.time) && c.time.length) {
    const b = block("Time");
    const ul = el("ul", "cv-team");
    ul.append(...c.time.map(teamItem));
    b.append(ul);
    d.append(b);
  }

  const s = c.sessao;
  if (s) {
    const b = block("Sessão");
    const g = el("div", "cv-grid");
    g.append(
      cell("Abates", fmtNum(s.abates)),
      cell("Capturas", fmtNum(s.capturas)),
      cell("Shinies", fmtNum(s.shinies), isNum(s.shinies) && s.shinies > 0 ? "good" : null),
      cell("Fugas", fmtNum(s.fugas)),
      cell("Mortes", fmtNum(s.mortes), isNum(s.mortes) && s.mortes > 0 ? "bad" : null),
      cell("Abates/h", fmtNum(s.abatesHora)),
      cell("Ouro ganho", fmtNum(s.ouro)),
      cell("XP ganho", fmtNum(s.xp)),
      cell("Capturas/h", fmtNum(s.capturasHora)),
    );
    b.append(g);
    d.append(b);
  }

  if (c.lives) {
    const b = block("Lives");
    b.append(el("div", "cv-lives", c.lives));
    d.append(b);
  }

  if (isNum(c.rodandoDesde) && !c.off) {
    d.append(el("div", "cv-running", `Rodando há ${duration(Date.now() - c.rodandoDesde)}`));
  }

  if (!d.childElementCount) {
    d.append(el("p", "cv-empty", c.off ? "Sem dados com a conta desligada." : "O jogo ainda não mandou detalhes."));
  }
  return d;
}

function card(c: Conta): HTMLElement {
  const st = status(c);
  const article = el("article", `cv-card${st.problem && !c.off ? " problem" : ""}${c.off ? " off" : ""}`);

  const head = el("div", "cv-head");
  const l1 = el("div", "cv-line1");
  l1.append(el("span", `cv-dot ${st.dot}`), el("span", "cv-name", c.nome || "Conta"), el("span", "cv-nick", c.nick || ""));
  head.append(l1);

  const sub = el("div", "cv-sub");
  sub.append(el("span", `cv-state ${st.dot}`, st.label));
  const where = st.problem ? null : place(c.local);
  if (where) sub.append(` · ${where}`);
  head.append(sub);

  if (isNum(c.nivel)) {
    const lvl = el("div", "cv-level");
    lvl.append(el("b", "num", `Nv ${fmtInt.format(c.nivel)}`));
    if (isNum(c.nivelPct)) lvl.append(bar(c.nivelPct), el("span", "num", `${fmtPct.format(c.nivelPct)}%`));
    head.append(lvl);
  }

  if (isNum(c.ouro) || isNum(c.gemas) || c.sessao) {
    const m = el("div", "cv-metrics");
    m.append(
      cell("Ouro", fmtNum(c.ouro)),
      cell("Gemas", fmtNum(c.gemas)),
      cell("Ouro/h", fmtNum(c.sessao?.ouroHora)),
      cell("XP/h", fmtNum(c.sessao?.xpHora)),
    );
    head.append(m);
  }

  article.append(head, details(c));
  return article;
}

function render(state: State) {
  const accounts = state.contas ?? [];
  if (!accounts.length) {
    list.replaceChildren();
    empty.textContent = "Nenhuma conta no deck.";
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  list.replaceChildren(...accounts.map(card));
}

let busy = false;
async function refresh() {
  if (busy) return;
  busy = true;
  try {
    render(await invoke<State>("companion_view_state"));
  } catch (err) {
    empty.textContent = `Não consegui ler o estado das contas: ${String(err)}`;
    empty.hidden = false;
  } finally {
    busy = false;
  }
}

void refresh();
setInterval(() => void refresh(), 2000);
