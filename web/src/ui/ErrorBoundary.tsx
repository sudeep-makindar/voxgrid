import { Component, type ErrorInfo, type ReactNode } from 'react';

/**
 * Keeps one broken panel from blanking the whole console. The audio engine and transport live
 * outside React, so broadcasting continues while the panel offers a retry.
 */
export class ErrorBoundary extends Component<
  { children: ReactNode; label?: string; fullscreen?: boolean },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[voxgrid] UI error in ${this.props.label ?? 'component'}`, error, info.componentStack);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div
        className={
          this.props.fullscreen ? 'flex h-full items-center justify-center p-6' : 'vx-glass vx-sm h-full'
        }
      >
        <div className="flex flex-col items-start gap-2 p-4 text-sm">
          <div className="vx-label text-red">{this.props.label ?? 'Panel'} crashed</div>
          <div className="vx-mono text-xs text-muted">{this.state.error.message}</div>
          <div className="text-xs text-muted">
            Audio keeps running. Retry the panel, or reload the page if it persists.
          </div>
          <div className="flex gap-2">
            <button type="button" className="vx-btn" onClick={() => this.setState({ error: null })}>
              Retry
            </button>
            <button type="button" className="vx-btn vx-ghost" onClick={() => location.reload()}>
              Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}
