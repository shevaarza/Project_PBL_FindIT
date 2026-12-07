'use client';

/** The inline onclick handlers of admin/backups.php as small client components. */

export function BackupNowButton({ running }: { running: boolean }) {
  return (
    <button
      type="submit"
      className="btn btn-primary"
      disabled={running}
      onClick={(e) => {
        const b = e.currentTarget;
        const form = b.form;
        e.preventDefault();
        b.disabled = true;
        b.textContent = 'Backing up…';
        form?.submit();
      }}
    >
      Backup Now
    </button>
  );
}

export function RestoreNowButton() {
  return (
    <button
      type="submit"
      className="btn btn-primary"
      onClick={(e) => {
        const b = e.currentTarget;
        const form = b.form;
        if (form && form.checkValidity()) {
          e.preventDefault();
          b.disabled = true;
          b.textContent = 'Restoring…';
          form.submit();
        }
      }}
    >
      Restore now
    </button>
  );
}
