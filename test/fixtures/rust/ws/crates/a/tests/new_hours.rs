#[test]
fn hours_wrap() {
    assert_eq!(alpha::civil::time::hour(25), 1);
}
