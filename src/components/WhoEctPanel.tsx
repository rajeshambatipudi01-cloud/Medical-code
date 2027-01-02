import { useEffect, useState } from 'react';

const ECT_SCRIPT_ID = 'who-icd11-ect-v1-8';
const ECT_SCRIPT_URL = 'https://icdcdn.who.int/embeddedct/icd11ect-1.8.js';
const ECT_STYLE_ID = 'who-icd11-ect-v1-8-css';
const ECT_STYLE_URL = 'https://icdcdn.who.int/embeddedct/icd11ect-1.8.css';

type WhoEctSelection = {
  code?: string;
  title?: string;
  foundationUri?: string;
  linearizationUri?: string;
  selectedText?: string;
  [key: string]: unknown;
};

type EctConfig = {
  apiServerUrl: string;
  apiSecured: boolean;
  mode: 'docker_local' | 'who_cloud' | 'unconfigured';
};

declare global {
  interface Window {
    ECT?: {
      Handler: {
        configure: (
          settings: { apiServerUrl: string; apiSecured: boolean; autoBind: boolean; source: 'mms' },
          callbacks?: {
            selectedEntityFunction?: (entity: WhoEctSelection) => void;
            getNewTokenFunction?: () => Promise<string>;
          },
        ) => void;
        bind: (instanceId: string) => void;
      };
    };
  }
}

export function WhoEctPanel() {
  const [status, setStatus] = useState('Loading WHO Embedded Coding Tool…');
  const [selection, setSelection] = useState<WhoEctSelection | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [mode, setMode] = useState<EctConfig['mode']>('unconfigured');

  useEffect(() => {
    let cancelled = false;
    let script = document.getElementById(ECT_SCRIPT_ID) as HTMLScriptElement | null;

    const initialize = async () => {
      try {
        const configResponse = await fetch('/api/india/ect-config', { credentials: 'same-origin' });
        if (!configResponse.ok) throw new Error('Could not load WHO ECT configuration from the server.');
        const config = (await configResponse.json()) as EctConfig;
        if (cancelled) return;
        setMode(config.mode);

        const bindTool = () => {
          if (cancelled) return;
          if (!window.ECT?.Handler) {
            setStatus('WHO ECT script loaded, but its handler is unavailable. Reload the tool.');
            return;
          }
          try {
            const callbacks = {
              selectedEntityFunction: (entity: WhoEctSelection) => setSelection(entity),
              ...(config.apiSecured
                ? {
                    getNewTokenFunction: async () => {
                      const response = await fetch('/api/india/ect-token', {
                        credentials: 'same-origin',
                        headers: { Accept: 'application/json' },
                      });
                      if (!response.ok) throw new Error('WHO authentication token request failed.');
                      const result = (await response.json()) as { token?: string };
                      if (typeof result.token !== 'string' || !result.token) {
                        throw new Error('WHO authentication endpoint returned no token.');
                      }
                      return result.token;
                    },
                  }
                : {}),
            };
            window.ECT.Handler.configure(
              {
                apiServerUrl: config.apiServerUrl,
                apiSecured: config.apiSecured,
                source: 'mms',
                autoBind: false,
              },
              callbacks,
            );
            window.ECT.Handler.bind('1');
            setStatus(
              config.mode === 'who_cloud'
                ? 'WHO production cloud API connected using server-issued OAuth tokens.'
                : config.mode === 'docker_local'
                  ? 'Connected to the configured self-hosted WHO ICD-API.'
                  : 'WHO developer-test server active. Non-production exploration only.',
            );
          } catch (error) {
            setStatus(error instanceof Error ? error.message : 'WHO ECT could not be initialized.');
          }
        };

        if (window.ECT?.Handler) {
          bindTool();
          return;
        }

        if (!script) {
          script = document.createElement('script');
          script.id = ECT_SCRIPT_ID;
          script.src = ECT_SCRIPT_URL;
          script.async = true;
          document.head.appendChild(script);
        }
        const onLoad = () => bindTool();
        const onError = () => {
          if (!cancelled) setStatus('Could not load the WHO ECT script. Check network access and retry.');
        };
        script.addEventListener('load', onLoad);
        script.addEventListener('error', onError);
        if (window.ECT?.Handler) bindTool();
        return () => {
          script?.removeEventListener('load', onLoad);
          script?.removeEventListener('error', onError);
        };
      } catch (error) {
        if (!cancelled) setStatus(error instanceof Error ? error.message : 'WHO ECT initialization failed.');
      }
    };

    let detach: (() => void) | undefined;
    void initialize().then((cleanup) => { detach = cleanup; });
    return () => {
      cancelled = true;
      detach?.();
    };
  }, [loadAttempt]);

  const selectedCode = typeof selection?.code === 'string' ? selection.code : '';
  const selectedTitle = typeof selection?.title === 'string' ? selection.title : '';

  return (
    <section className="rounded-xl border border-indigo-200 bg-white p-5 space-y-3">
      <link rel="stylesheet" href={ECT_STYLE_URL} id={ECT_STYLE_ID} />
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">WHO ICD-11 Embedded Coding Tool</h2>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-slate-600">
            {mode === 'who_cloud'
              ? 'WHO production cloud API with OAuth tokens obtained server-side.'
              : mode === 'docker_local'
                ? 'Connected to the configured self-hosted WHO ICD-API.'
                : 'Public WHO developer-test API for non-production exploration only.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setSelection(null);
            setStatus('Reloading WHO Embedded Coding Tool…');
            setLoadAttempt((value) => value + 1);
          }}
          className="shrink-0 rounded-lg border border-indigo-200 px-3 py-1.5 text-xs font-medium text-indigo-800 hover:bg-indigo-50"
        >
          Reload ECT
        </button>
      </div>

      <p role="status" className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">{status}</p>

      <div data-ctw-ino="1" className="space-y-2">
        <input
          className="ctw-input w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900"
          type="text"
          autoComplete="off"
          aria-label="Search WHO ICD-11 concepts"
          placeholder="Search a WHO ICD-11 concept…"
        />
        <div className="ctw-window min-h-24 w-full rounded-lg border border-slate-200 bg-white" />
      </div>

      {selection && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 space-y-1">
          <p className="text-xs font-semibold text-emerald-900">Captured WHO selection — review only</p>
          {selectedCode && <p className="font-mono text-sm text-slate-900">{selectedCode}</p>}
          {selectedTitle && <p className="text-sm text-slate-800">{selectedTitle}</p>}
          {typeof selection.foundationUri === 'string' && (
            <p className="break-all text-[11px] text-slate-600">Foundation URI: {selection.foundationUri}</p>
          )}
          <p className="text-[11px] text-emerald-900">
            This selection is not saved to a patient record and does not create or approve a diagnosis.
          </p>
        </div>
      )}

      <p className="text-[11px] leading-relaxed text-slate-500">
        Do not enter identifiable patient information. ECT is a reference lookup only; selections do not bypass
        the server-side coding gate or human coder review.
      </p>
    </section>
  );
}
