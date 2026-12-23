import { Directory, File, Paths } from 'expo-file-system';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { aoSair } from '../api/sessao';

const pasta = () => new Directory(Paths.cache, 'exportacao');

// O arquivo leva dado de saúde. Ele não some logo depois de compartilhar, porque o app de destino
// ainda pode estar lendo: some na próxima exportação, ao apagar os dados, ao sair da conta e na
// partida do app.
export function apagarCopia(): void {
  const alvo = pasta();
  if (alvo.exists) alvo.delete();
}

aoSair(async () => apagarCopia());
try {
  apagarCopia();
} catch {
  // Falha de limpeza não impede o app de abrir. A próxima exportação tenta de novo.
}

export async function entregarArquivo(nome: string, conteudo: string): Promise<void> {
  if (!(await isAvailableAsync())) throw new Error('sem_compartilhar');
  apagarCopia();
  const destino = pasta();
  destino.create({ intermediates: true });
  const arquivo = new File(destino, nome);
  arquivo.write(conteudo);
  await shareAsync(arquivo.uri, { mimeType: 'application/json', dialogTitle: 'Guardar os dados exportados' });
}
