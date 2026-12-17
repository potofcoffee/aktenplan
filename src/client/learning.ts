/** Formularaktionen im Lernzentrum ohne Seitenwechsel ausführen. */

const statusElement = document.querySelector<HTMLElement>('[data-learning-status]');
const listElement = document.querySelector<HTMLElement>('[data-learning-list]');
const boundForms = new WeakSet<HTMLFormElement>();
const submitters = new WeakMap<HTMLFormElement, HTMLButtonElement>();

function message(text: string, error = false): void {
  if (!statusElement) return;
  statusElement.textContent = text;
  statusElement.classList.toggle('text-danger', error);
  statusElement.focus();
}

function payload(form: HTMLFormElement, button: HTMLButtonElement | null): Record<string, unknown> {
  const data = new FormData(form);
  if (button?.name) data.set(button.name, button.value);
  const result: Record<string, unknown> = {};
  for (const [key, value] of data.entries()) {
    if (key === 'ids') {
      const ids = result['ids'];
      if (Array.isArray(ids)) ids.push(value);
      else result['ids'] = [value];
    } else if (typeof value === 'string') {
      result[key] = value;
    }
  }
  return result;
}

async function refreshList(): Promise<void> {
  const response = await fetch(location.href, {
    credentials: 'same-origin',
    headers: { accept: 'text/html' },
  });
  if (!response.ok) throw new Error('Die Liste konnte nicht aktualisiert werden.');
  const documentPage = new DOMParser().parseFromString(await response.text(), 'text/html');
  const freshList = documentPage.querySelector('[data-learning-list]');
  if (listElement)
    listElement.innerHTML = freshList
      ? freshList.innerHTML
      : '<p>Keine passenden Vorschläge vorhanden.</p>';
  documentPage.querySelectorAll<HTMLElement>('[data-stat]').forEach((source) => {
    const key = source.dataset['stat'];
    const current = key ? document.querySelector<HTMLElement>(`[data-stat="${key}"]`) : null;
    if (current) current.textContent = source.textContent;
  });
  bindForms();
}

async function submit(
  form: HTMLFormElement,
  button: HTMLButtonElement | null,
  body: Record<string, unknown>,
): Promise<void> {
  form.querySelectorAll<HTMLButtonElement>('button').forEach((item) => {
    item.disabled = true;
  });
  message('Aktion wird ausgeführt …');
  try {
    const response = await fetch(form.action, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    });
    const result = (await response.json()) as { ok?: boolean; fehler?: string };
    if (!response.ok || result.ok !== true) {
      message(result.fehler ?? 'Die Aktion wurde abgelehnt.', true);
      return;
    }
    await refreshList();
    message(
      Array.isArray(body['ids'])
        ? `Stapelaktion für ${body['ids'].length} Vorschläge ausgeführt.`
        : 'Aktion ausgeführt.',
    );
  } catch {
    message('Die Aktion konnte nicht ausgeführt werden.', true);
  } finally {
    form.querySelectorAll<HTMLButtonElement>('button').forEach((item) => {
      item.disabled = false;
    });
  }
}

/** Klicks und Tastatureingaben auf der Markierung dürfen das Akkordeon nicht umschalten. */
function bindSelectionControls(): void {
  const stop = (event: Event): void => {
    const target = event.target;
    if (target instanceof Element && target.closest('[data-learning-select]'))
      event.stopPropagation();
  };
  document.addEventListener('click', stop);
  document.addEventListener('keydown', stop);
}

function bindSelectAll(): void {
  const button = document.querySelector<HTMLButtonElement>('#batch-select-all');
  if (!button) return;
  button.addEventListener('click', () => {
    document
      .querySelectorAll<HTMLInputElement>('[data-learning-list] input[name="ids"]')
      .forEach((checkbox) => {
        checkbox.checked = true;
      });
    message('Alle sichtbaren Vorschläge markiert.');
  });
}

function bindForms(): void {
  document.querySelectorAll<HTMLFormElement>('form[data-learning-form]').forEach((form) => {
    if (boundForms.has(form)) return;
    boundForms.add(form);
    form.addEventListener('click', (event) => {
      const target = event.target;
      if (target instanceof HTMLButtonElement && target.name === 'aktion')
        submitters.set(form, target);
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const button =
        submitters.get(form) ?? form.querySelector<HTMLButtonElement>('button[name="aktion"]');
      void submit(form, button, payload(form, button));
    });
  });
}

bindForms();
bindSelectAll();
bindSelectionControls();
