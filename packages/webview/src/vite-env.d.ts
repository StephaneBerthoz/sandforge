/// <reference types="vite/client" />

/** Build-time version injected by Vite define config. */
declare const __APP_VERSION__: string;

/**
 * The loaders of the English catalogue's namespaces and of their pieces, one
 * module each (`englishCatalogue` in vite.config.ts).
 */
declare module 'virtual:english-catalogue' {
  export const englishNamespaceLoaders: Readonly<
    Record<string, () => Promise<{ default: Record<string, unknown> }>>
  >;
}

/**
 * The words of `common` a panel and the sidebar start with: the namespace
 * without its pieces, which their catalogues hold in place of the whole of it.
 */
declare module 'virtual:english-catalogue/common' {
  type Common = (typeof import('./i18n/locales/en.json'))['common'];
  const common: Omit<Common, 'rowNote'>;
  export default common;
}
