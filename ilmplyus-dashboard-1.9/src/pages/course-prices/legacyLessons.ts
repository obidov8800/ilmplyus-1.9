import type { CoursePrice } from '../../types';

/**
 * Dashboard narx shakli darslar soni va bitta dars narxini so'raydi. Excel importida bu maydonlar yo'q, shu sabab
 * import payloadi oldingi yozuvdagi darslar soni (bo'lmasa standart 12) va oylik narxdan hisoblangan dars narxidan
 * foydalanadi. Backend davomat hisobida `lesson_price` ni ishlatadi.
 */
export const DEFAULT_LESSONS_COUNT = 12;

/** Shu filial+kurs+daraja bo'yicha eng so'nggi narxdagi darslar soni (yo'q bo'lsa — standart). */
export function previousLessonsCount(
  prices: CoursePrice[],
  branchId: number | string,
  courseId: number | string,
  levelId: number | string,
): number {
  const last = prices
    .filter(
      (p) =>
        String(p.branch_id) === String(branchId) &&
        String(p.course_id) === String(courseId) &&
        String(p.level_id) === String(levelId),
    )
    .sort((a, b) => b.id - a.id)[0];
  return last && last.lessons_count > 0 ? last.lessons_count : DEFAULT_LESSONS_COUNT;
}

/** Shu yozuvdagi bir dars narxi; eski yozuvda bo'lmasa oylik narxdan hisoblanadi. */
export function previousLessonPrice(
  prices: CoursePrice[],
  branchId: number | string,
  courseId: number | string,
  levelId: number | string,
): number {
  const last = prices
    .filter(
      (p) =>
        String(p.branch_id) === String(branchId) &&
        String(p.course_id) === String(courseId) &&
        String(p.level_id) === String(levelId),
    )
    .sort((a, b) => b.id - a.id)[0];
  if (!last) return 0;

  const savedPrice = Number(last.lesson_price);
  if (Number.isFinite(savedPrice) && savedPrice > 0) return savedPrice;

  const lessonsCount = Number(last.lessons_count) || DEFAULT_LESSONS_COUNT;
  return Math.round((Number(last.new_price) || 0) / lessonsCount);
}

/** Backend talab qiladigan `lessons_count` + `lesson_price` (= oylik narx ÷ darslar soni). */
export const legacyLessonFields = (monthlyPrice: number, lessonsCount: number) => ({
  lessons_count: lessonsCount,
  lesson_price: Math.round(monthlyPrice / lessonsCount),
});
