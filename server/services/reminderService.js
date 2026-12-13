/**
 * Backward-compatible facade over centralized notificationsService
 * (Asia/Tashkent 16:00 & 21:00 daily reminders + round/draw/season events).
 */
const {
  notifyNewRoundOpened,
  checkDailyTashkentReminders,
  startNotificationsScheduler
} = require('./notificationsService');

module.exports = {
  sendRoundOpenReminders: notifyNewRoundOpened,
  checkUpcomingDeadlines: checkDailyTashkentReminders,
  startReminderScheduler: startNotificationsScheduler
};
