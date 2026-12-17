const copyButton = document.querySelector<HTMLButtonElement>('[data-copy-redirect]');
const status = document.querySelector<HTMLElement>('[data-copy-status]');

if (copyButton) {
  copyButton.addEventListener('click', () => {
    const value = copyButton.dataset['copyValue'] ?? '';
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        if (status) status.textContent = 'Weiterleitungs-URI kopiert.';
      })
      .catch(() => {
        if (status)
          status.textContent = 'Kopieren nicht möglich. Bitte den Wert manuell markieren.';
      });
  });
}

document.documentElement.classList.add('js');
