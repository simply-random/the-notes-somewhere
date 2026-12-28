import { Component, type ErrorInfo, type ReactNode } from 'react';

/** Shows the error instead of a blank screen; notes are untouched (they live in IndexedDB). */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page-view empty-page">
        <div>
          <p>Something went wrong showing this page: {this.state.error.message}</p>
          <button className="add-inline" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
        </div>
      </div>
    );
  }
}
