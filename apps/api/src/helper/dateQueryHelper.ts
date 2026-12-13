import { resetHours } from '@ghostfolio/common/helper';

import { addDays } from 'date-fns';

import { DateQuery } from '../app/portfolio/interfaces/date-query.interface';

export class DateQueryHelper {
  public handleDateQueryIn(dateQuery: DateQuery): {
    query: DateQuery;
    dates: Date[];
  } {
    let dates: Date[] = [];
    let query = dateQuery;
    const inDates = dateQuery.in;

    if (inDates && inDates.length > 0) {
      dates = inDates;
      const end = Math.max(...dates.map((d) => d.getTime()));
      const start = Math.min(...dates.map((d) => d.getTime()));
      query = {
        gte: resetHours(new Date(start)),
        lt: resetHours(addDays(end, 1))
      };
    }
    return { query, dates };
  }
}
