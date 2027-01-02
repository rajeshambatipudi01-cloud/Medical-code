import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error: Error) {
    console.error('Workbench UI error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-canvas text-ink flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-xl border border-line bg-surface p-6 space-y-4 text-center">
            <h1 className="text-lg font-semibold text-ink">Something went wrong</h1>
            <p className="text-sm text-ink-muted leading-relaxed">
              The workbench encountered an unexpected error. Your saved Playbook and Shift History remain safely in browser storage.
            </p>
            {this.state.message && (
              <p className="rounded-lg bg-canvas px-3 py-2 font-mono text-xs text-ink-secondary">
                {this.state.message}
              </p>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center justify-center rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer"
            >
              Reload Workbench
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
