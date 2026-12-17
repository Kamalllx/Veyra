import next from 'eslint-config-next';

export default [
  ...next,
  {
    ignores: ['.next/**', 'next-env.d.ts'],
  },
  {
    rules: {
      '@next/next/no-img-element': 'off',
    },
  },
];
