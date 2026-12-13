import React from 'react';

/** Error boundary (v0.2.32): Settings going blank — the whole window
 *  black with only the native menu bar — was a render/effect error
 *  unmounting the entire React tree, because no boundary existed
 *  anywhere in the renderer. A boundary shows a plain-language panel
 *  instead of a black window, reports the error to agent-log.jsonl,
 *  and offers a way back. Your chats and data are safe — only the
 *  page that failed is replaced. English UI strings (software is
 *  English-only). */
interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** Where the error happened ("Settings", "OpenBuddy"). */
  section: string;
  /** What the back button does (e.g. return to chat). When absent
   *  the button reloads the app instead. */
  onReset?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export default class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    try {
      window.agent.log.rendererError({
        message: `${this.props.section}: ${error.message}`,
        stack: `${error.stack ?? ''}\nComponent stack:${info.componentStack ?? ''}`,
        where: `error-boundary:${this.props.section}`,
      });
    } catch {
      // Reporting must never break the page.
    }
  }

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="view">
        <div className="card">
          <h2>Something went wrong on this page</h2>
          <p>
            {this.props.section} hit an unexpected error and could not be shown. Your chats and data are safe —
            this is only the page that failed.
          </p>
          <p className="muted">{error.message}</p>
          <p className="muted">This error was written to the install log.</p>
          <div className="row">
            <button
              className="btn primary"
              onClick={() => {
                this.setState({ error: null });
                if (this.props.onReset) this.props.onReset();
                else window.location.reload();
              }}
            >
              {this.props.onReset ? 'Back to chat' : 'Reload OpenBuddy'}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
