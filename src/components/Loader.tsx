/** Shown while the app opens: three lines of a note being written. */
export function Loader({ label = 'Loading' }: { label?: string }) {
  return (
    <span className="lines-loader" role="status" aria-label={label}>
      <span />
      <span />
      <span />
    </span>
  );
}
