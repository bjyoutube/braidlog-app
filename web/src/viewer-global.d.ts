export {};

declare global {
  interface Window {
    /** Set by the separately built viewer bundle once it has loaded. */
    __braidlogViewer?: {
      open: (request: {
        url: string;
        name: string;
        locale: string;
        labels: { loading: string; failed: string; download: string; close: string; retry: string };
        onClose?: () => void;
      }) => void;
      close: () => void;
    };
  }
}
