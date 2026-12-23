const preset = require('jest-expo/jest-preset');

// O Phosphor publica cada ícone em TSX, então o Babel precisa compilar o pacote no teste.
const [compilar, ...resto] = preset.transformIgnorePatterns;

module.exports = {
  preset: 'jest-expo',
  testMatch: ['**/*.test.ts', '**/*.test.tsx'],
  testPathIgnorePatterns: ['/node_modules/', '/dist/'],
  transformIgnorePatterns: [compilar.replace('(?!(', '(?!(phosphor-react-native|'), ...resto],
};
