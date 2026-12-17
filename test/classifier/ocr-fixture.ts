/** Synthetische OCR-Belege für simulierte Modellantworten – keine echten Dokumentdaten. */

function germanDate(iso: string): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(iso);
  if (!parts) return iso;
  return `${Number(parts[3])}.${Number(parts[2])}.${parts[1]}`;
}

/** Ergänzt die vom Modell behaupteten Fakten um OCR-Fundstellen und Rollen. */
export function syntheticOcr(facts: Record<string, unknown>): string {
  const parts = ['SYNTHETISCHER OCR-TEXT'];
  const issueDate = typeof facts['issueDate'] === 'string' ? facts['issueDate'] : '';
  if (issueDate) {
    parts.push(`Ausgestellt am ${germanDate(issueDate)}.`);
  } else if (typeof facts['referencePeriod'] === 'string' && facts['referencePeriod']) {
    parts.push(`Abrechnungszeitraum ${facts['referencePeriod']}.`);
  }
  const names = Array.isArray(facts['affectedPersons'])
    ? facts['affectedPersons'].filter((name): name is string => typeof name === 'string')
    : [];
  if (names.length) parts.push(`Betroffen: ${names.join(', ')}.`);
  if (facts['jointContext'] === 'family') parts.push('Familie Fischer.');
  if (facts['jointContext'] === 'couple') parts.push('Gemeinsam als Ehepaar.');
  return parts.join(' ');
}
