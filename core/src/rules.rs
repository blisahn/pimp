use crate::model::*;
use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use chrono_tz::Tz;
use std::collections::{HashMap, HashSet};

fn deadline(d: &mut Deadline, now: DateTime<Utc>, zone: Tz, today: NaiveDate) {
    // A gap or overlap does not identify a unique instant. Keep the original fields.
    d.local = d
        .time
        .zip(d.zone)
        .and_then(|(time, source)| source.from_local_datetime(&d.date.and_time(time)).single())
        .map(|instant| instant.with_timezone(&zone));
    let date = d.local.map_or(d.date, |local| local.date_naive());
    d.days_left = (date - today).num_days();
    d.passed = d.local.map_or(date < today, |local| local < now);
}

fn deadline_order(d: &Deadline) -> (i64, bool, Option<DateTime<Tz>>, Id) {
    (d.days_left, d.local.is_none(), d.local, d.id)
}

fn task_order(t: &Task) -> (bool, Priority, bool, Option<NaiveDate>, Id) {
    (
        t.done_at.is_some(),
        t.priority,
        t.due.is_none(),
        t.due,
        t.id,
    )
}

pub(crate) fn derive(snapshot: &mut Snapshot, now: DateTime<Utc>, zone: Tz) {
    for task in &mut snapshot.tasks {
        task.overdue =
            task.done_at.is_none() && task.due.is_some_and(|date| date < snapshot.local_date);
    }
    let tasks: HashMap<_, _> = snapshot.tasks.iter().map(|t| (t.id, t)).collect();
    // Walk backwards so each open stage points to the next closed one, wrapping once.
    let mut stages = HashMap::new();
    for area in &snapshot.areas {
        let mut target = area.stages.iter().find(|s| s.closed).map(|s| s.id);
        for stage in area.stages.iter().rev() {
            if stage.closed {
                target = Some(stage.id);
            }
            stages.insert(stage.id, (stage.closed, target));
        }
    }
    for p in &mut snapshot.projects {
        for d in &mut p.deadlines {
            deadline(d, now, zone, snapshot.local_date);
        }
        // Date-only deadlines remain open through the entire local day.
        p.deadlines.sort_by_key(deadline_order);
        p.days_left = p
            .deadlines
            .iter()
            .find(|d| !d.passed)
            .or_else(|| p.deadlines.last())
            .map(|d| d.days_left);
        p.tasks.sort_by_key(|link| task_order(tasks[&link.task_id]));
        p.tasks_total = p.tasks.len();
        p.tasks_done = p
            .tasks
            .iter()
            .filter(|link| tasks[&link.task_id].done_at.is_some())
            .count();
        p.next_task = p
            .tasks
            .first()
            .filter(|link| tasks[&link.task_id].done_at.is_none())
            .map(|link| link.task_id);
        let (closed, target) = stages[&p.stage_id];
        p.health = if closed {
            Health::Done
        } else if p.deadlines.iter().any(|d| d.passed) {
            Health::Late
        } else if p.days_left.is_some_and(|n| n <= 14) && p.next_task.is_some() {
            Health::AtRisk
        } else {
            Health::OnTrack
        };
        p.completion_stage =
            target.filter(|_| !closed && p.tasks_total > 0 && p.tasks_done == p.tasks_total);
    }
    snapshot
        .projects
        .sort_by_key(|p| (p.health, p.days_left.is_none(), p.days_left, p.id));

    snapshot.next_deadline = snapshot
        .projects
        .iter()
        .filter(|p| p.health != Health::Done)
        .filter_map(|p| p.deadlines.iter().find(|d| !d.passed).map(|d| (p.id, d)))
        .min_by_key(|(_, d)| deadline_order(d))
        .map(|(project_id, d)| NextDeadline {
            project_id,
            deadline_id: d.id,
        });

    snapshot.done_by_day = [0; 7];
    snapshot.done_today.clear();
    snapshot.starred_done_today = 0;
    snapshot.today = Today::default();
    for task in &snapshot.tasks {
        let Some(at) = task.done_at.filter(|at| *at <= now) else {
            continue;
        };
        let age = (snapshot.local_date - at.with_timezone(&zone).date_naive()).num_days();
        if (0..7).contains(&age) {
            snapshot.done_by_day[6 - age as usize] += 1;
        }
        if age == 0 {
            snapshot.done_today.push(task.id);
            snapshot.starred_done_today += usize::from(task.starred);
        }
    }
    snapshot
        .done_today
        .sort_by_key(|id| std::cmp::Reverse(tasks[id].done_at));

    let active: HashSet<_> = snapshot
        .projects
        .iter()
        .filter(|p| p.health != Health::Done)
        .map(|p| p.id)
        .collect();
    let urgent: HashMap<_, _> = snapshot
        .projects
        .iter()
        .enumerate()
        .filter(|(_, p)| matches!(p.health, Health::Late | Health::AtRisk))
        .map(|(rank, p)| (p.id, rank))
        .collect();
    // Due tasks first, then the most urgent linked project, then normal task order.
    let mut focus = Vec::new();
    for t in snapshot.tasks.iter().filter(|t| t.done_at.is_none()) {
        let due = t.due.filter(|date| *date <= snapshot.local_date);
        let rank = t
            .project_ids
            .iter()
            .filter_map(|id| urgent.get(id))
            .min()
            .copied();
        if t.starred
            || rank.is_some()
            || (due.is_some() && t.project_ids.iter().any(|id| active.contains(id)))
        {
            focus.push((
                due.is_none(),
                due,
                rank.unwrap_or(usize::MAX),
                task_order(t),
                t.id,
            ));
        }
    }
    focus.sort_unstable();
    let groups = &mut snapshot.today;
    let mut seen = HashSet::new();
    for (_, due, _, _, id) in focus {
        seen.insert(id);
        if tasks[&id].starred {
            groups.starred.push(id);
        } else if tasks[&id].overdue {
            groups.overdue.push(id);
        } else if due.is_some() {
            groups.due_today.push(id);
        } else {
            groups.upcoming.push(id);
        }
    }
    groups.upcoming.extend(
        snapshot
            .projects
            .iter()
            .filter(|p| p.health == Health::OnTrack)
            .filter_map(|p| p.next_task)
            .filter(|id| seen.insert(*id)),
    );
}
