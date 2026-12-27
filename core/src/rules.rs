use crate::model::*;
use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use chrono_tz::Tz;
use std::collections::HashMap;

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
    let tasks: HashMap<_, _> = snapshot.tasks.iter().map(|t| (t.id, t)).collect();
    let stages: HashMap<_, _> = snapshot
        .areas
        .iter()
        .flat_map(|a| &a.stages)
        .map(|s| (s.id, s.closed))
        .collect();
    for p in &mut snapshot.projects {
        for d in &mut p.deadlines {
            deadline(d, now, zone, snapshot.today);
        }
        // Date-only deadlines remain open through the entire local day.
        p.deadlines
            .sort_by_key(|d| (d.days_left, d.local.is_none(), d.local, d.id));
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
        p.health = if stages[&p.stage_id] {
            Health::Done
        } else if p.deadlines.iter().any(|d| d.passed) {
            Health::Late
        } else if p.days_left.is_some_and(|n| n <= 14) && p.next_task.is_some() {
            Health::AtRisk
        } else {
            Health::OnTrack
        };
    }
    snapshot
        .projects
        .sort_by_key(|p| (p.health, p.days_left.is_none(), p.days_left, p.id));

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
        let due = t.due.filter(|date| *date <= snapshot.today);
        let rank = t
            .project_ids
            .iter()
            .filter_map(|id| urgent.get(id))
            .min()
            .copied();
        if due.is_some() || rank.is_some() {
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
    snapshot.focus = focus.into_iter().map(|entry| entry.4).collect();
}
