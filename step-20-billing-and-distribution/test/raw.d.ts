// Vite's `?raw` import: a file's text as a string (used to read the sample policies in tests).
declare module "*.md?raw" {
  const text: string;
  export default text;
}
