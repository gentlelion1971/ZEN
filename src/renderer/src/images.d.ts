// Image asset imports in the renderer (Vite emits the file and returns
// its URL). The tsconfig only includes "node" types, so Vite's own
// client types are not present — declare the asset modules here.
// All code, comments, log messages and docs in this project are English only.

declare module '*.png' {
  const src: string;
  export default src;
}

declare module '*.jpg' {
  const src: string;
  export default src;
}

declare module '*.webp' {
  const src: string;
  export default src;
}
