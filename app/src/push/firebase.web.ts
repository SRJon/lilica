// Sob demanda: quem não liga os avisos não baixa o Firebase.
export const carregarFirebase = () => Promise.all([import('firebase/app'), import('firebase/messaging')]);
