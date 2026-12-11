/* Backup and restore: everything lives in this browser, so the whole history can be saved to one file
   and brought back on any device. */

const BACKUP_APP = 'money';
const BACKUP_VERSION = 1;

function downloadBackup() {
  const data = { app: BACKUP_APP, version: BACKUP_VERSION, exportedAt: new Date().toISOString(), state };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = el('a');
  link.href = url;
  link.download = `money-backup-${toISO(today())}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  state.settings.lastBackupAt = toISO(today());
  save();
  render();
  showToast(`Backup downloaded: ${plural(state.transactions.length, 'transaction')}.`);
}

// Accepts a backup file from this app; anything else is refused before it can replace your data.
function readBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch (e) { return { error: 'That file is not a backup from this app.' }; }
  const saved = data && data.app === BACKUP_APP ? data.state : null;
  if (!saved || !saved.settings || !Array.isArray(saved.transactions)) return { error: 'That file is not a backup from this app.' };
  return { saved, exportedAt: data.exportedAt ? new Date(data.exportedAt) : null };
}

// Accepts a backup file from this app: the JSON backup, or the database itself (.sqlite). Anything else is refused
// before it can replace your data.
function restoreBackup(file) {
  const reader = new FileReader();
  reader.onload = async () => {
    const bytes = new Uint8Array(reader.result);
    const isDatabase = new TextDecoder().decode(bytes.slice(0, 15)) === 'SQLite format 3';
    if (isDatabase) {
      if (!window.moneyDb) { showToast('This browser can\'t open a database backup. Use the JSON backup instead.'); return; }
      if (!confirm('Replace everything in this app with the database backup? What is here now will be lost.')) return;
      try {
        await window.moneyDb.importFile(bytes);
        location.reload();
      } catch (err) {
        showToast(err.message || 'That file could not be restored.');
      }
      return;
    }
    const backup = readBackup(new TextDecoder().decode(bytes));
    if (backup.error) {
      showToast(backup.error);
      return;
    }
    const when = backup.exportedAt ? ` from ${backup.exportedAt.toLocaleDateString()}` : '';
    if (!confirm(`Replace everything in this browser with the backup${when}? It has ${plural(backup.saved.transactions.length, 'transaction')}. What is here now will be lost.`)) return;
    if (window.moneyDb) {
      const s = backup.saved;
      try {
        await window.moneyDb.replaceAll({ kv: { settings: s.settings, merchantRules: s.merchantRules || {}, limits: s.limits || [], removedImportIds: s.removedImportIds || [] }, transactions: s.transactions });
      } catch (err) {
        showToast(err.message || 'That backup could not be restored.');
        return;
      }
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(backup.saved));
    }
    location.reload();
  };
  reader.readAsArrayBuffer(file);
}

// The database as a file: opens in any SQLite tool, and restores here or on another device.
async function downloadDatabase() {
  if (!window.moneyDb) return;
  try {
    const bytes = await window.moneyDb.exportFile();
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.sqlite3' }));
    const link = el('a');
    link.href = url;
    link.download = `money-${toISO(today())}.sqlite`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    state.settings.lastBackupAt = toISO(today());
    save();
    render();
    showToast(`Database downloaded: ${plural(state.transactions.length, 'transaction')}.`);
  } catch (err) {
    showToast(err.message || 'The database could not be exported.');
  }
}

function renderBackupNote() {
  const last = state.settings.lastBackupAt;
  const where = window.moneyDb ? 'Your history is stored in a SQLite database on this device.' : 'Your history lives only in this browser.';
  $('backup-note').textContent = last
    ? `${where} Last backup: ${parseISO(last).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}.`
    : `${where} A backup lets you restore it here or on another device.`;
  $('backup-database').hidden = !window.moneyDb;
}

$('backup-download').addEventListener('click', downloadBackup);
$('backup-database').addEventListener('click', downloadDatabase);
$('backup-restore').addEventListener('click', () => $('backup-file').click());
$('backup-file').addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) restoreBackup(file);
});
