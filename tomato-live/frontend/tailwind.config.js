/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        tomato: {
          50: '#fff1f2',
          100: '#ffe1e3',
          200: '#ffc7cb',
          400: '#ff5d68',
          500: '#e23744',
          600: '#cb202d',
          700: '#a91b25',
          900: '#6e1017',
        },
        ink: '#1c1c1c',
        muted: '#696969',
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'Inter', 'system-ui', 'sans-serif'],
        display: ['"Outfit"', '"Plus Jakarta Sans"', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        card: '0 4px 20px rgba(28, 28, 28, 0.06)',
        'card-hover': '0 14px 36px rgba(28, 28, 28, 0.12)',
        float: '0 12px 32px rgba(226, 55, 68, 0.25)',
      },
    },
  },
  plugins: [],
};
