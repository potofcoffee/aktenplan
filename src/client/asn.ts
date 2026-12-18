const STORAGE_KEY = 'aktenplan.asn.einstellungen.v1';
const FELDER = [
  'profil',
  'praefix',
  'modus',
  'startAsn',
  'anzahl',
  'startPosition',
  'versatzX',
  'versatzY',
  'qrGroesse',
  'ruhigzone',
  'zweizeilig',
] as const;

type Feld = (typeof FELDER)[number];

function formular(): HTMLFormElement | null {
  return document.querySelector<HTMLFormElement>('[data-asn-form]');
}

function feld(name: Feld): HTMLInputElement | HTMLSelectElement | null {
  return document.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
}

function status(text: string): void {
  const element = document.querySelector<HTMLElement>('[data-asn-status]');
  if (element) element.textContent = text;
}

function istCheckbox(input: HTMLInputElement | HTMLSelectElement): input is HTMLInputElement {
  return input instanceof HTMLInputElement && input.type === 'checkbox';
}

function wertSetzen(input: HTMLInputElement | HTMLSelectElement, value: string): void {
  if (istCheckbox(input)) input.checked = value === 'an';
  else input.value = value;
}

function wertLesen(input: HTMLInputElement | HTMLSelectElement): string {
  if (istCheckbox(input)) return input.checked ? 'an' : 'aus';
  return input.value;
}

function laden(): void {
  try {
    const roh = window.localStorage.getItem(STORAGE_KEY);
    if (!roh) return;
    const gespeichert: unknown = JSON.parse(roh);
    if (!gespeichert || typeof gespeichert !== 'object') return;
    for (const [name, value] of Object.entries(gespeichert as Record<string, unknown>)) {
      if (!FELDER.includes(name as Feld) || typeof value !== 'string') continue;
      const input = feld(name as Feld);
      if (input && !('readOnly' in input && input.readOnly)) wertSetzen(input, value);
    }
  } catch {
    // Ungültige lokale Werte werden verworfen; das Formular bleibt benutzbar.
  }
}

function speichern(): void {
  const werte: Record<string, string> = {};
  for (const name of FELDER) {
    const input = feld(name);
    if (input) werte[name] = wertLesen(input);
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(werte));
  } catch {
    // Browser ohne Speicher: Korrekturwerte gelten nur für diese Sitzung.
  }
}

function hinweis(): void {
  const anzahl = Number(feld('anzahl')?.value ?? '0');
  const start = Number(feld('startPosition')?.value ?? '0');
  const modus = feld('modus')?.value ?? 'vorschau';
  if (!Number.isFinite(anzahl) || anzahl < 1) {
    status('Bitte eine gültige Anzahl eingeben.');
    return;
  }
  if (!Number.isFinite(start) || start < 0 || start > 188) {
    status('Die Startposition muss zwischen 0 und 188 liegen.');
    return;
  }
  const letzte = start + anzahl - 1;
  const seiten = Math.floor(letzte / 189) + 1;
  status(
    modus === 'kalibrierung'
      ? 'Kalibrierungsbogen mit Umrissen, Referenzmarken und 100-mm-Maßstab.'
      : `${anzahl} Etiketten, ${seiten} Seite(n), letzte Position ${letzte} auf Bogen ${seiten}.`,
  );
}

document.documentElement.classList.add('js');
laden();
hinweis();
for (const name of FELDER)
  feld(name)?.addEventListener('change', () => {
    speichern();
    hinweis();
  });
formular()?.addEventListener('submit', () => speichern());
document.querySelector('[data-asn-kalibrierung]')?.addEventListener('submit', () => speichern());
