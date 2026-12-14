mod helper;
mod nested;

#[test]
fn adds() {
    assert_eq!(alpha::add(1, 1), helper::two());
}
