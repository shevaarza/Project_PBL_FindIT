import { Fragment } from 'react';

/** nl2br(): line breaks of a text become <br />. React escapes the text itself. */
export function Nl2br({ text }: { text: string }) {
  const lines = String(text).split(/\r\n|\r|\n/);
  return (
    <>
      {lines.map((line, i) => (
        <Fragment key={i}>
          {i > 0 && <br />}
          {line}
        </Fragment>
      ))}
    </>
  );
}
