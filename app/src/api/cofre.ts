import * as SecureStore from 'expo-secure-store';

const CHAVE = 'lilica_sessao';

// Chave do aparelho perdida, por exemplo depois de restaurar o backup, vale como sem sessão.
export async function ler(): Promise<string | undefined> {
  try {
    return (await SecureStore.getItemAsync(CHAVE)) || undefined;
  } catch {
    await apagar();
    return undefined;
  }
}

// Sem gravar, a sessão vale só até fechar o app. O item antigo sai, porque pode ser de outra pessoa.
export async function guardar(token: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(CHAVE, token);
  } catch {
    await apagar();
  }
}

// Se o item não sai, o vazio toma o lugar do token, e `ler` trata vazio como sem sessão.
export async function apagar(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(CHAVE);
  } catch {
    await SecureStore.setItemAsync(CHAVE, '').catch(() => undefined);
  }
}
