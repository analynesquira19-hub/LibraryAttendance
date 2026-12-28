type Child = Node | string | number | null | undefined | false | Child[];
type Props = Record<string, unknown>;

/** Builds an element. Text is always inserted as text, never as HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  apply(el, props);
  add(el, children);
  return el;
}

export function svg(tag: string, props?: Props | null, ...children: Child[]): SVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  apply(el, props);
  add(el, children);
  return el;
}

function apply(el: Element, props?: Props | null) {
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (name.startsWith('on')) el.addEventListener(name.slice(2), value as EventListener);
    else if (name === 'value') (el as HTMLInputElement).value = String(value);
    else el.setAttribute(name, value === true ? '' : String(value));
  }
}

function add(el: Element, children: Child[]) {
  for (const child of children) {
    if (Array.isArray(child)) add(el, child);
    else if (child !== null && child !== undefined && child !== false) el.append(child instanceof Node ? child : String(child));
  }
}

let toastTimer = 0;
export function toast(message: string, bad = false) {
  const el = document.getElementById('toast')!;
  // A drawn tick says it worked before the words are read.
  el.replaceChildren(...(bad ? [] : [svg('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' }, svg('path', { d: 'M4 10.5l4 4 8-9', pathLength: 1 }))]), message);
  el.className = bad ? 'show bad' : 'show';
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), bad ? 8000 : 4000);
}

export function field(label: string, input: HTMLElement, hint?: string) {
  return h('label', { class: 'field' }, h('span', null, label), input, hint && h('small', null, hint));
}

export function select(name: string, options: [value: string, label: string][], value = '') {
  const el = h('select', { name }, options.map(([v, l]) => h('option', { value: v }, l)));
  el.value = value;
  return el;
}

/** Opens a modal. The promise settles when it closes, however that happens. */
export function modal(title: string, body: Node[], className = ''): { dialog: HTMLDialogElement; closed: Promise<void> } {
  const dialog = h('dialog', { class: className, 'aria-label': title }, h('h2', null, title), body);
  document.body.append(dialog);
  dialog.showModal();
  const closed = new Promise<void>((done) => dialog.addEventListener('close', () => { dialog.remove(); done(); }, { once: true }));
  return { dialog, closed };
}

/** A form in a modal. Stays open and shows the message when saving fails. Resolves true once saved. */
export async function formModal(title: string, fields: Node[], action: string, save: (data: Record<string, string>) => Promise<void>, danger = false): Promise<boolean> {
  let saved = false;
  const error = h('p', { class: 'error', role: 'alert' });
  const submit = h('button', { class: danger ? 'danger' : 'primary' }, action);
  const form = h('form', {
    onsubmit: async (event: SubmitEvent) => {
      event.preventDefault();
      error.textContent = '';
      submit.disabled = true;
      try {
        await save(Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v)])));
        saved = true;
        dialog.close();
      } catch (err) {
        error.textContent = (err as Error).message;
      } finally {
        submit.disabled = false;
      }
    },
  }, fields, error, h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'), submit));
  const { dialog, closed } = modal(title, [form]);
  await closed;
  return saved;
}

export function pager(page: number, total: number, size: number, go: (page: number) => void) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages === 1) return null;
  return h('nav', { class: 'pager', 'aria-label': 'Pages' },
    h('button', { disabled: page <= 1, onclick: () => go(page - 1) }, 'Previous'),
    h('span', null, `Page ${page} of ${pages}`),
    h('button', { disabled: page >= pages, onclick: () => go(page + 1) }, 'Next'));
}
