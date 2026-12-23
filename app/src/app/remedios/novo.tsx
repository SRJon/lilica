import { useRouter } from 'expo-router';
import { FormRemedio } from '../../telas/FormRemedio';

export default function NovoRemedio() {
  const roteador = useRouter();
  return <FormRemedio aoSalvar={({ id }) => roteador.replace(`/remedios/${encodeURIComponent(id)}`)} />;
}
