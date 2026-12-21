from scripts.yt_timing import proportional_word_times, sentence_fallback, word_timing

def test_proportional_fallback_covers_duration():
    x=proportional_word_times('एक दो तीन',0,9)
    assert len(x)==3 and abs(x[0][1])<1e-6 and abs(x[-1][2]-9)<1e-6

def test_sentence_fallback_and_no_timestamp_fallback():
    assert len(sentence_fallback('एक दो। तीन चार।',0,4))==4
    assert len(word_timing('one two',3))==2
