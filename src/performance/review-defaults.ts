/**
 * The questionnaire a company starts with: short on purpose. Long forms are
 * the most common complaint about review tools, and four forward-looking
 * questions are what teams actually finish.
 */
export type ReviewQuestionType = 'TEXT' | 'RATING';
export type ReviewAudience = 'BOTH' | 'SELF' | 'MANAGER';

export interface ReviewQuestion {
  id: string;
  type: ReviewQuestionType;
  title: string;
  help?: string;
  audience: ReviewAudience;
  required: boolean;
}

export interface ScalePoint {
  value: number;
  label: string;
}

export interface ReviewAnswer {
  text?: string;
  rating?: number;
}
export type ReviewAnswers = Record<string, ReviewAnswer>;

export const DEFAULT_SCALE: ScalePoint[] = [
  { value: 1, label: 'Под очакванията' },
  { value: 2, label: 'Частично покрива очакванията' },
  { value: 3, label: 'Покрива очакванията' },
  { value: 4, label: 'Надхвърля очакванията' },
  { value: 5, label: 'Изключително представяне' },
];

export const DEFAULT_TEMPLATE_NAME = 'Стандартна оценка';

export const DEFAULT_QUESTIONS: ReviewQuestion[] = [
  {
    id: 'achievements',
    type: 'TEXT',
    title: 'Кои са най-важните постижения през периода?',
    help: 'Конкретни резултати, завършени задачи, принос към екипа.',
    audience: 'BOTH',
    required: true,
  },
  {
    id: 'improve',
    type: 'TEXT',
    title: 'Какво може да се подобри?',
    help: 'Умения, навици или начин на работа, върху които си струва да се работи.',
    audience: 'BOTH',
    required: true,
  },
  {
    id: 'goals',
    type: 'TEXT',
    title: 'Какви са целите за следващия период?',
    help: 'Две-три ясни цели, по които после може да се види напредъкът.',
    audience: 'BOTH',
    required: true,
  },
  {
    id: 'support',
    type: 'TEXT',
    title: 'Каква подкрепа е нужна?',
    help: 'Обучение, ресурси или помощ от ръководителя и екипа.',
    audience: 'BOTH',
    required: false,
  },
];
