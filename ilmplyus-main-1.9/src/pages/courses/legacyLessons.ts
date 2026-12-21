import type { CoursePrice } from '@/types/course.types';

/**
 * Kurs narxi shaklidagi dars soni va bir dars narxi uchun boshlang'ich qiymatlar. Backend bu ikki qiymatni saqlaydi;
 * davomat hisobida `lesson_price` ishlatiladi.
 */
export const DEFAULT_LESSONS_COUNT = 12;

/** Shu filial+kurs+daraja bo'yicha eng so'nggi narxdagi darslar soni (yo'q bo'lsa — standart). */
function previousCoursePrice(
  prices: CoursePrice[],
  branchId: number | string,
  courseId: number | string,
  levelId: number | string,
): CoursePrice | null {
  return prices
    .filter(
      (p) =>
        String(p.branch_id) === String(branchId) &&
        String(p.course_id) === String(courseId) &&
        String(p.level_id) === String(levelId),
    )
    .sort((a, b) => b.id - a.id)[0] ?? null;
}

export function previousLessonsCount(
  prices: CoursePrice[],
  branchId: number | string,
  courseId: number | string,
  levelId: number | string,
): number {
  const last = previousCoursePrice(prices, branchId, courseId, levelId);
  return last && last.lessons_count > 0 ? last.lessons_count : DEFAULT_LESSONS_COUNT;
}

/** Oldingi narxdagi bir dars summasi; eski yozuvda bo'lmasa oylik narxdan hisoblanadi. */
export function previousLessonPrice(
  prices: CoursePrice[],
  branchId: number | string,
  courseId: number | string,
  levelId: number | string,
): number {
  const last = previousCoursePrice(prices, branchId, courseId, levelId);
  if (!last) return 0;

  const price = Number(last.lesson_price);
  if (Number.isFinite(price) && price > 0) return price;

  const count = Number(last.lessons_count) || DEFAULT_LESSONS_COUNT;
  return Math.round((Number(last.new_price) || 0) / count);
}

