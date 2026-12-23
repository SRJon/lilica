import { useRouter } from 'expo-router';
import { Botao } from '../componentes/Botao';
import { MolduraDeAcesso } from '../componentes/MolduraDeAcesso';
import { Texto } from '../componentes/Texto';

// Endereço que não existe no app. O endereço digitado não aparece: ele pode trazer código de convite.
export default function EnderecoNaoEncontrado() {
  const roteador = useRouter();
  return (
    <MolduraDeAcesso titulo="Endereço não encontrado">
      <Texto papel="base">O link pode estar incompleto ou ter mudado.</Texto>
      <Botao tipo="cheio" rotulo="Ir para Hoje" aoTocar={() => roteador.replace('/')} testID="endereco-acao" />
    </MolduraDeAcesso>
  );
}
