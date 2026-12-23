export class SemAleatorio extends Error {
  constructor() {
    super('aparelho sem gerador aleatório seguro');
    Object.setPrototypeOf(this, SemAleatorio.prototype);
    this.name = 'SemAleatorio';
  }
}

type ExpoNativo = { expo?: { uuidv4?: () => string } };

// O Hermes não traz `crypto`. No aparelho, o expo-modules-core expõe o gerador do sistema.
export function novoId(): string {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    return formatar(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  }
  const nativo = (globalThis as ExpoNativo).expo?.uuidv4;
  if (!nativo) throw new SemAleatorio();
  return nativo().toLowerCase();
}

function formatar(bytes: Uint8Array): string {
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
