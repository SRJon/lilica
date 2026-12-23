import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { usarPaciente } from '../../../api/cliente';
import { usarRemedio } from '../../../api/consultas';
import { SemFicha } from '../../../telas/FichaDoRemedio';
import { FormRemedio } from '../../../telas/FormRemedio';

export default function CadastroDoRemedio() {
  const { remedio } = useLocalSearchParams<{ remedio: string | string[] }>();
  const id = Array.isArray(remedio) ? remedio[0] : remedio;
  const roteador = useRouter();
  const consulta = usarRemedio(usarPaciente().id, id);
  const [guardadoEm] = useState(consulta.dataUpdatedAt);
  // Salvar grava todos os campos: abrir com o dado guardado desfaria a alteração recente de outra pessoa.
  // `isFetchedAfterMount` não serve, porque leitura que falha também o liga. Depois da primeira leitura boa,
  // o formulário não sai mais da tela, e falha de atualização não apaga nada.
  if (!consulta.data || consulta.dataUpdatedAt === guardadoEm) return <SemFicha consulta={{ ...consulta, data: undefined }} />;
  return <FormRemedio key={id} remedio={consulta.data} aoSalvar={(ficha) => roteador.dismissTo(`/remedios/${encodeURIComponent(ficha.id)}`)} />;
}
