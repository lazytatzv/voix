import React from 'react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** Optional label shown in the fallback (e.g. "Export"). */
  label?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Catches render/lifecycle errors and shows a readable fallback instead of
 * leaving the whole window black with no diagnostics. The original error is
 * always logged to the console for bug reports.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error(`[ErrorBoundary${this.props.label ? `: ${this.props.label}` : ''}]`, error, info);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-[#101112] p-8">
        <div className="max-w-xl w-full border border-[#7f1d2d] bg-[#16171a] p-6 space-y-4">
          <h2 className="text-sm font-semibold text-[#f3b7bf] font-mono">
            {this.props.label ? `${this.props.label} — ` : ''}Something went wrong
          </h2>
          <p className="text-xs text-[#c4c7c5] leading-relaxed">
            The UI hit an unexpected error. Copy the message below into a bug report.
          </p>
          <pre className="text-[11px] font-mono text-[#e3e3e3] bg-[#0d0e10] border border-[#2a2c30] p-3 overflow-auto max-h-48 whitespace-pre-wrap break-all">
            {String(error.stack || error.message || error)}
          </pre>
          <div className="flex gap-2">
            <button
              type="button"
              className="px-3 py-1.5 text-xs font-mono bg-[#24272b] hover:bg-[#2e3135] border border-[#3a3d42] text-[#e3e3e3]"
              onClick={() => this.setState({ error: null })}
            >
              Try again
            </button>
            <button
              type="button"
              className="px-3 py-1.5 text-xs font-mono bg-[#24272b] hover:bg-[#2e3135] border border-[#3a3d42] text-[#e3e3e3]"
              onClick={() => window.location.reload()}
            >
              Reload app
            </button>
          </div>
        </div>
      </div>
    );
  }
}
