/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: '#080c16',
        pitch: '#0d261c',
      },
    },
  },
  plugins: [],
};
