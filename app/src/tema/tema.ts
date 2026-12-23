import { useSyncExternalStore } from 'react';
import { useColorScheme } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { tokens, type Cores } from './tokens';

export type Preferencia = 'sistema' | 'claro' | 'escuro';

export const CHAVE_TEMA = 'lilica.tema';

const PREFERENCIAS: readonly Preferencia[] = ['sistema', 'claro', 'escuro'];

function ehPreferencia(valor: string | null): valor is Preferencia {
  return valor !== null && (PREFERENCIAS as readonly string[]).includes(valor);
}

export function escuroEfetivo(preferencia: Preferencia, sistema: string | null | undefined): boolean {
  if (preferencia === 'escuro') return true;
  if (preferencia === 'claro') return false;
  return sistema === 'dark';
}

// A preferência é uma só para o app inteiro: trocar numa tela repinta todas.
let preferenciaAtual: Preferencia = 'sistema';
let leituraPedida = false;
let escolhida = false;
const ouvintes = new Set<() => void>();

function publicar(p: Preferencia): void {
  preferenciaAtual = p;
  ouvintes.forEach((avisar) => avisar());
}

async function lerPreferencia(): Promise<void> {
  try {
    const valor = await AsyncStorage.getItem(CHAVE_TEMA);
    // A escolha feita durante a leitura vence o valor antigo do aparelho.
    if (!escolhida && ehPreferencia(valor)) publicar(valor);
  } catch {
    // Sem leitura, o tema continua o do sistema.
  }
}

function assinar(avisar: () => void): () => void {
  ouvintes.add(avisar);
  if (!leituraPedida) {
    leituraPedida = true;
    void lerPreferencia();
  }
  return () => {
    ouvintes.delete(avisar);
  };
}

const lerAtual = (): Preferencia => preferenciaAtual;

function definir(p: Preferencia): void {
  escolhida = true;
  publicar(p);
  // Sem gravação, a escolha vale até o app fechar.
  AsyncStorage.setItem(CHAVE_TEMA, p).catch(() => undefined);
}

export function usarTema(): {
  cores: Cores;
  escuro: boolean;
  preferencia: Preferencia;
  definir(p: Preferencia): void;
} {
  const sistema = useColorScheme();
  const preferencia = useSyncExternalStore(assinar, lerAtual, lerAtual);
  const escuro = escuroEfetivo(preferencia, sistema);
  return {
    cores: escuro ? tokens.cor.escuro : tokens.cor.claro,
    escuro,
    preferencia,
    definir,
  };
}
