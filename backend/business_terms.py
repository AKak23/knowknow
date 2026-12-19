"""Built-in business abbreviations shared by ordinary entity matching and scoped rules."""

ABBREVIATIONS = {'家庭宽带': ('家宽',)}


def abbreviated_names(label):
    for canonical, aliases in ABBREVIATIONS.items():
        if canonical in label:
            for alias in aliases:
                yield label.replace(canonical, alias)
