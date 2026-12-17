import { runDeadlineCheck } from '../../src/check-deadlines.mjs';

export default async () => {
    try {
          await runDeadlineCheck();
    } catch (error) {
      console.error('Falha na verificação agendada do Estou bem:', error);
      throw error;
    }
};

export const config = {
  schedule: '*/15 * * * *'
};
