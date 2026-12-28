import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { CaptureApp } from './components/Capture';

/** Opened as the quick capture window (?capture): just the note box. */
const CAPTURE = new URLSearchParams(location.search).has('capture');

export function Root() {
  return <ErrorBoundary>{CAPTURE ? <CaptureApp /> : <App />}</ErrorBoundary>;
}
