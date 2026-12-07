/** A backup step failed in a way that has a safe, user-readable message. */
export class BackupFailure extends Error {
  codeName: string;

  constructor(message: string, codeName = 'FAILED') {
    super(message);
    this.name = 'BackupFailure';
    this.codeName = codeName;
  }
}
