import {
  studentLessonSelect,
  studentReportSelect,
  studentRescheduleRequestSelect,
} from './student-select';

describe.each([
  ['lesson', studentLessonSelect],
  ['report', studentReportSelect],
  ['reschedule request', studentRescheduleRequestSelect],
])('student %s select', (_, select) => {
  const json = JSON.stringify(select);

  it('has no staff-only or personal fields', () => {
    expect(json).not.toMatch(
      /"(price|teacherRate|lessonPrice|extraNotes|bonusApplied|bonusAmount|login|password|contacts|birthDate|staffRoles|telegramChatId|telegramBindingVersion|securityVersion)"/,
    );
  });

  it('does not pull whole related records', () => {
    expect(json).not.toMatch(
      /"(teacher|student|user|report|lesson|createdBy|resolvedBy|enrollment)":true/,
    );
  });
});
