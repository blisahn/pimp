use crate::agent::fold_turkish;

/// Only the user's own words can authorize an immediate save.
pub fn requests_memory(message: &str) -> bool {
    let mut requested = false;
    for line in message
        .lines()
        .map(str::trim_start)
        .filter(|line| !line.starts_with("> "))
    {
        let line = fold_turkish(line);
        let words: Vec<_> = line
            .split(|c: char| !c.is_alphanumeric() && c != '_')
            .filter(|word| !word.is_empty())
            .collect();
        for i in 0..words.len() {
            match &words[i..] {
                ["i" | "we" | "they" | "you", "remember", ..]
                | [
                    "do" | "did" | "can" | "could" | "would",
                    "you",
                    "still",
                    "remember",
                    ..,
                ]
                | ["not", "remember" | "save" | "add" | "keep", ..]
                | ["do" | "did" | "can", "not", ..]
                | ["remind" | "never" | "cannot", ..]
                | [
                    "don" | "didn" | "can" | "won" | "wouldn" | "shouldn" | "couldn",
                    "t",
                    ..,
                ]
                | ["dont" | "didnt" | "cant" | "hatirlama" | "hatirlat", ..] => return false,
                ["hatirla", ..]
                | ["aklinda", "tut", ..]
                | [
                    "hafizana" | "hafizaya" | "bellegine",
                    "kaydet" | "ekle" | "yaz",
                    ..,
                ]
                | ["remember", "this" | "that", ..]
                | ["keep", "in", "mind", ..] => requested = true,
                ["save" | "add", rest @ ..] => {
                    requested |= (0..=4.min(rest.len())).any(|n| {
                        matches!(
                            rest[n..],
                            ["to", "memory", ..] | ["to", "your", "memory", ..]
                        )
                    });
                }
                _ => {}
            }
        }
    }
    requested
}

#[test]
fn explicit_requests() {
    for (expected, cases) in [
        (
            true,
            &[
                "bunu HATIRLA!",
                "Aklında   tut",
                "hafızana kaydet",
                "Bunu not olarak hafızaya ekle",
                "HAFIZAYA EKLE",
                "belleğine yaz",
                "Remember this.",
                "I want you to remember this.",
                "remember that",
                "Keep in mind",
                "Save this to your memory",
                "add my preferred units to memory",
                "> don't remember this\nBunu hatırla",
            ][..],
        ),
        (
            false,
            &[
                "> bunu hatırla\nno",
                " > Remember that",
                "hatırlat",
                "hatırlama",
                "hatırlamıyorum",
                "hatırlıyor musun",
                "unremember this",
                "remember thisthing",
                "remember",
                "don't remember this",
                "do not remember that",
                "didn’t remember this",
                "can't remember that",
                "do you remember this?",
                "I remember that",
                "Do you still remember this?",
                "remind me",
                "Don't save it to memory",
                "add a b c d e to memory",
                "save a task",
                "hatırla_bunu",
                "aklında tutma",
                "hafızaya yazma",
            ][..],
        ),
    ] {
        for text in cases {
            assert_eq!(requests_memory(text), expected, "{text}");
        }
    }
}
