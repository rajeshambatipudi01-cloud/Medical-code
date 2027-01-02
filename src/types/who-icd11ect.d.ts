declare module '@whoicd/icd11ect' {
  export interface EctSelectedEntity {
    iNo?: string;
    linearizationUri?: string;
    foundationUri?: string;
    code?: string;
    title?: string;
    selectedText?: string;
    searchQuery?: string;
    bestMatchText?: string;
    uri?: string;
  }

  export interface EctSettings {
    apiServerUrl: string;
    apiSecured?: boolean;
    autoBind?: boolean;
    source?: string;
    minorVersion?: string;
    icdMinorVersion?: string;
    icdLinearization?: string;
    language?: string;
    popupMode?: boolean;
    includePostcoordination?: boolean;
    wordsAvailable?: boolean;
    flexisearchAvailable?: boolean;
    searchByCodeOrURI?: boolean;
    chapterFilter?: string;
    height?: string;
    enableKeyboardShortcuts?: boolean;
  }

  export interface EctCallbacks {
    selectedEntityFunction?: (selectedEntity: EctSelectedEntity) => void;
    getNewTokenFunction?: () => Promise<string | null>;
    searchEndedFunction?: (e: { iNo?: string }) => void;
  }

  export const Handler: {
    configure: (settings: EctSettings, callbacks?: EctCallbacks) => void;
    bind: (iNo: string | number) => void;
    search: (iNo: string | number, query: string) => void;
    clear: (iNo: string | number) => void;
    changeMinorVersion: (iNo: string | number, minorVersion: string) => void;
    changeLanguage: (iNo: string | number, language: string) => void;
    changeSource: (iNo: string | number, source: string) => void;
    overwriteSettings: (iNo: string | number, settings: Partial<EctSettings>) => void;
  };
}
